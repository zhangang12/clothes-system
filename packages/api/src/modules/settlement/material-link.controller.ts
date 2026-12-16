import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get,
  NotFoundException, Param, ParseIntPipe, Patch, Request, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { IsInt, IsPositive, IsString, Matches, Max, MaxLength } from 'class-validator';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { UserRole, type CostSheetEdits, isManualCostKey } from '@i9/types';
import { ChangeLog } from '../../common/changelog/change-log.entity';
import { currentCompanyId } from '../../common/company-scope';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { checkPair, SettlementAccessInterceptor } from './settlement-access';

export class LinkMaterialDto {
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER)
  materialId: number;

  @IsString() @Matches(/^[a-f0-9]{64}$/)
  revision: string;

  @IsString() @Matches(/\S/) @MaxLength(180)
  basis: string;
}

type Material = {
  id: string; order_no: string; order_id: string; item_name: string; unit_price: string;
  color: string; unit: string; supplier: string; ordered: string; part: string;
};

@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('settlements')
@Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
@UseInterceptors(SettlementAccessInterceptor)
@Controller('settlements')
export class MaterialLinkController {
  constructor(private readonly db: DataSource) {}

  // 合并合同的表头订单只用于核对客户，订单款号必须取自合同行。
  private async inspect(manager: EntityManager, lineId: number, lock: boolean) {
    const company = currentCompanyId();
    if (!company) throw new ForbiddenException('请选择当前公司');
    if (!Number.isSafeInteger(lineId) || lineId <= 0) throw new BadRequestException('合同明细编号无效');
    const suffix = lock ? ' FOR UPDATE' : '';
    const [line] = await manager.query(
      `SELECT cm.id, cm.order_material_id, cm.contract_id, c.contract_no, c.order_id, h.customer_id,
         TRIM(cm.style_no) style_no, TRIM(cm.item_name) item_name, cm.color, cm.unit,
         cm.qty, cm.unit_price, cm.amount, f.name supplier
       FROM contract_material cm JOIN contract c ON c.id=cm.contract_id
       JOIN order_main h ON h.id=c.order_id AND h.company_id=c.company_id AND h.deleted=0
       LEFT JOIN factory f ON f.id=c.factory_id
       WHERE cm.id=? AND c.company_id=? AND c.deleted=0 AND c.status<>'CANCELLED'
         AND c.type='MATERIAL' AND c.currency='CNY' AND h.customer_id>0
         AND (c.stamped_at IS NOT NULL OR c.portal_status IN ('STAMPED','SHIPPING','RECONCILED','COMPLETED'))
         AND TRIM(cm.style_no)<>'' AND TRIM(cm.item_name)<>''` + suffix, [lineId, company]);
    if (!line) throw new NotFoundException('本公司未找到可补充来源的已签材料合同明细');
    if (line.order_material_id != null) throw new ConflictException('该合同明细已有来源，请刷新核对');

    const conflicting = await manager.query(
      `SELECT cm.id FROM contract_material cm JOIN order_material m ON m.id=cm.order_material_id
       JOIN order_main o ON o.id=m.order_id
       WHERE cm.contract_id=? AND (NOT (o.company_id <=> ?) OR NOT (o.customer_id <=> ?) OR o.deleted<>0)
       LIMIT 1` + suffix, [line.contract_id, company, line.customer_id]);
    if (conflicting.length) throw new BadRequestException('合同已有来源的客户或公司不一致，请先核实合同');

    const orders = await manager.query(
      `SELECT id FROM order_main WHERE company_id=? AND deleted=0 AND customer_id=?
        AND style_no=? AND BINARY TRIM(style_no)=BINARY ? ORDER BY id` + suffix,
      [company, line.customer_id, line.style_no, line.style_no]);
    const ids = orders.map(o => o.id);
    if (!ids.length) throw new BadRequestException('本公司未找到同客户、同行款号的订单');

    // 同款成本表可覆盖多张订单。合同表头订单、同款订单及明确引用本合同的结算单均须检查。
    const settlements = await manager.query(
      `SELECT s.company_id,s.cost_company_id,s.settlement_scope,s.status,s.profit_reviewed_at,s.cost_sheet_edits
       FROM settlement s WHERE s.deleted=0 AND (
         (s.company_id=? AND s.order_id IN (?)) OR
         ((s.company_id=? OR s.cost_company_id=?) AND (
           JSON_CONTAINS(s.cross_options, ?, '$.contractIds') OR
           EXISTS (SELECT 1 FROM settlement_cost sc JOIN reconciliation r ON r.reconcile_no=sc.reconcile_no
                   WHERE sc.settlement_id=s.id AND r.contract_id=? AND r.company_id=?)))
       ) ORDER BY s.id` + suffix,
      [company, [...ids, line.order_id], company, company, String(line.contract_id), line.contract_id, company]);
    for (const s of settlements) {
      if (s.settlement_scope === 'CROSS_COMPANY') checkPair(+s.company_id, +s.cost_company_id);
      if (s.status !== 'DRAFT' || s.profit_reviewed_at) throw new ConflictException('关联结算已确认或利润已复核，不能补充来源');
    }

    const materials: Material[] = await manager.query(
      `SELECT m.id,m.order_id,o.order_no,m.item_name,m.part,m.color,m.unit,m.supplier,
          COALESCE(m.final_purchase,m.total_purchase,m.qty) ordered,m.unit_price
       FROM order_material m JOIN order_main o ON o.id=m.order_id
       WHERE m.order_id IN (?) AND BINARY TRIM(m.item_name)=BINARY ?
       ORDER BY m.order_id,m.id` + suffix, [ids, line.item_name]);
    // 其他合同已使用的用料不再接受补挂，避免重复计入成本。
    const linked = materials.length ? await manager.query(
      `SELECT cm.order_material_id FROM contract_material cm JOIN contract c ON c.id=cm.contract_id
       WHERE cm.order_material_id IN (?) AND c.deleted=0 AND c.status<>'CANCELLED'` + suffix,
      [materials.map(m => m.id)]) : [];
    const used = new Set(linked.map(m => String(m.order_material_id)));
    const candidates = materials.filter(m => !used.has(String(m.id)));
    const only = candidates.length === 1 ? candidates[0] : null;
    const suggestedId = only && only.unit_price != null && +only.unit_price === +line.unit_price &&
      (!line.color || line.color === only.color) && (!line.unit || line.unit === only.unit) &&
      (!line.supplier || line.supplier === only.supplier) ? only.id : null;
    const revision = createHash('sha256').update(JSON.stringify([line, candidates])).digest('hex');
    return { view: { line, candidates, suggestedId, revision }, settlements };
  }

  @Get('material-link/:lineId')
  async choices(@Param('lineId', ParseIntPipe) lineId: number) {
    return this.db.transaction(async manager => (await this.inspect(manager, lineId, false)).view);
  }

  @Patch('material-link/:lineId')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  async bind(@Param('lineId', ParseIntPipe) lineId: number, @Body() dto: LinkMaterialDto, @Request() req: any) {
    return this.db.transaction(async manager => {
      const { view, settlements } = await this.inspect(manager, lineId, true);
      if (view.revision !== dto.revision) throw new ConflictException('合同或订单用料已变化，请重新核对');
      const material = view.candidates.find(m => String(m.id) === String(dto.materialId));
      if (!material) throw new BadRequestException('请选择可用的同款、同客户、同品名订单用料');
      for (const s of settlements) {
        const edits: CostSheetEdits = typeof s.cost_sheet_edits === 'string' ? JSON.parse(s.cost_sheet_edits) : s.cost_sheet_edits;
        if (edits?.rows?.some(row => row.key === String(material.id) ||
          (isManualCostKey(row.key) && row.name?.trim() === view.line.item_name))) {
          throw new ConflictException('该用料已有手填成本，请先核实并恢复来源或删除同名手填费用');
        }
      }
      const update = await manager.query(
        'UPDATE contract_material SET order_material_id=? WHERE id=? AND contract_id=? AND order_material_id IS NULL',
        [dto.materialId, lineId, view.line.contract_id]);
      if (update.affectedRows !== 1) throw new ConflictException('合同来源已变化，请刷新核对');
      await manager.insert(ChangeLog, {
        biz_type: 'CONTRACT', biz_id: Number(view.line.contract_id), field: '补充用料来源',
        old_value: '合同明细 #' + lineId + ' 无来源',
        new_value: `明细 #${lineId} · ${view.line.style_no} · ${view.line.item_name} → ${material.order_no} 用料 #${material.id} · ${dto.basis.trim()}`,
        operator_id: req.user.id,
      });
      return { lineId, materialId: dto.materialId };
    });
  }
}
