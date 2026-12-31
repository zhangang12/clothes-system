<template>
  <div class="edit-page">
    <!-- 顶部工具栏 -->
    <div class="toolbar">
      <div class="title-wrap">
        <el-button link :icon="Back" @click="goBack">返回</el-button>
        <span class="title">工厂资料 · {{ modeLabel }}</span>
        <el-tag v-if="form.factoryNo" size="small" type="primary">{{ form.factoryNo }}</el-tag>
      </div>
      <div class="ops">
        <el-button v-if="!readonly" type="primary" :icon="Check" :loading="saving" @click="save">保存</el-button>
        <el-button v-if="editId" :icon="CopyDocument" @click="copyAsNew">复制为新建</el-button>
      </div>
    </div>

    <el-form ref="formRef" scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" :model="form" :rules="rules" label-width="96px" :disabled="readonly" class="form-body">
      <!-- 1. 主要信息 -->
      <section-block title="1. 主要信息" badge="10 字段">
        <el-row :gutter="16">
          <el-col :span="8">
            <el-form-item label="系统编号">
              <el-input v-model="form.factoryNo" placeholder="保存后系统自动生成 S001" readonly />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="业务显示编号"><el-input v-model="form.displayNo" maxlength="20" placeholder="选填，例如 TCJHPG" /></el-form-item>
          </el-col><el-col :span="8">
            <el-form-item label="工厂类型" prop="type" required>
              <el-select v-model="form.type" placeholder="主身份" style="width:100%">
                <el-option v-for="t in factoryTypes" :key="t.value" :label="t.label" :value="t.value" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="附加身份">
              <el-select v-model="form.extraTypes" multiple collapse-tags placeholder="双身份(选填)" style="width:100%">
                <el-option v-for="t in factoryTypes" :key="t.value" :label="t.label" :value="t.value" :disabled="t.value === form.type" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="能否开票">
              <el-switch v-model="form.canInvoice" active-text="是" inactive-text="否" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="厂商名称" prop="name" required>
              <el-input v-model="form.name" placeholder="厂商全称，不可重复" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="联系人">
              <el-input v-model="mainContactName" placeholder="自动取联系人首行，可直接填写" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="联系人电话">
              <el-input v-model="mainContactPhone" placeholder="自动取联系人首行，可直接填写" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="所在省份">
              <el-select v-model="form.province" clearable filterable allow-create default-first-option placeholder="请选择或直接输入" style="width:100%" @change="onProvinceChange">
                <el-option v-for="p in provinces" :key="p" :label="p" :value="p" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="所在城市">
              <el-select v-model="form.city" clearable filterable allow-create default-first-option placeholder="请选择或直接输入（县市可手填）" style="width:100%">
                <el-option v-for="c in cityOptions" :key="c" :label="c" :value="c" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="开发时间">
              <el-date-picker v-model="form.developDate" type="date" value-format="YYYY-MM-DD" style="width:100%" />
            </el-form-item>
          </el-col>
          <el-col :span="16">
            <el-form-item label="详细地址">
              <el-input v-model="form.address" />
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <el-form-item label="业务范围">
              <el-input v-model="form.businessScope" />
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="信用等级"><el-select v-model="form.grade" clearable placeholder="A/B/C" style="width:100%"><el-option label="A级" value="A" /><el-option label="B级" value="B" /><el-option label="C级" value="C" /></el-select></el-form-item></el-col>
        </el-row>
      </section-block>

      <!-- 联系人明细表 -->
      <section-block title="▸ 明细表：联系人" badge="7 列">
        <div v-if="!readonly" class="subtable-ops">
          <el-button size="small" :icon="Plus" @click="addContact">新增行</el-button>
          <el-button size="small" :icon="Minus" :disabled="!selectedContacts.length" @click="removeContacts">删除</el-button>
          <span class="hint">保存时自动取首行姓名/手机回填主表联系人</span>
        </div>
        <el-table :data="form.contacts" size="small" border @selection-change="(v: any[]) => selectedContacts = v">
          <el-table-column type="selection" width="40" />
          <el-table-column type="index" label="#" width="44" />
          <el-table-column label="姓名" min-width="110">
            <template #default="{ row }"><el-input v-model="row.name" size="small" /></template>
          </el-table-column>
          <el-table-column label="部门" width="120">
            <template #default="{ row }"><el-input v-model="row.department" size="small" /></template>
          </el-table-column>
          <el-table-column label="职务" width="120">
            <template #default="{ row }"><el-input v-model="row.title" size="small" /></template>
          </el-table-column>
          <el-table-column label="电话号码" width="150">
            <template #default="{ row }"><el-input v-model="row.phone" size="small" placeholder="座机" /></template>
          </el-table-column>
          <el-table-column label="手机号码" width="140">
            <template #default="{ row }"><el-input v-model="row.mobile" size="small" /></template>
          </el-table-column>
          <el-table-column label="电子邮件" min-width="160">
            <template #default="{ row }"><el-input v-model="row.email" size="small" /></template>
          </el-table-column>
          <el-table-column label="备注" min-width="120">
            <template #default="{ row }"><el-input v-model="row.remark" size="small" /></template>
          </el-table-column>
        </el-table>
      </section-block>

      <!-- 2 / 3. 财务信息 -->
      <section-block title="2. 财务信息" badge="5 字段">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="开户银行"><el-input v-model="form.bankName" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="银行账号"><el-input v-model="form.bankAccount" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="公司税号"><el-input v-model="form.taxNo" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="开票电话"><el-input v-model="form.invoicePhone" /></el-form-item></el-col>
          <el-col :span="16"><el-form-item label="开票地址"><el-input v-model="form.invoiceAddress" /></el-form-item></el-col>
        </el-row>
      </section-block>

      <section-block title="3. 财务信息(2)" badge="5 字段">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="开户银行(2)"><el-input v-model="form.bankName2" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="银行账号(2)"><el-input v-model="form.bankAccount2" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="公司税号(2)"><el-input v-model="form.taxNo2" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="开票电话(2)"><el-input v-model="form.invoicePhone2" /></el-form-item></el-col>
          <el-col :span="16"><el-form-item label="开票地址(2)"><el-input v-model="form.invoiceAddress2" /></el-form-item></el-col>
        </el-row>
      </section-block>

      <!-- 4. 备注信息 -->
      <section-block title="4. 备注信息" badge="7 字段">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="法人代表"><el-input v-model="form.legalRep" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="注册资金"><el-input v-model="form.registeredCapital" type="number" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="设立时间"><el-date-picker v-model="form.establishedDate" type="date" value-format="YYYY-MM-DD" style="width:100%" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="年销售额"><el-input v-model="form.annualSales" type="number" /></el-form-item></el-col>
          <el-col :span="16"><el-form-item label="代表客户"><el-input v-model="form.representativeCustomers" /></el-form-item></el-col>
          <el-col :span="24"><el-form-item label="质量证书"><el-input v-model="form.qualityCerts" type="textarea" :rows="2" /></el-form-item></el-col>
          <el-col :span="24">
            <el-form-item label="工厂电子章">
              <FileUpload
                v-model="form.sealUrl"
                :limit="1"
                accept="image/*"
                list-type="picture-card"
                :disabled="readonly"
                tip="供应商也可在门户自助上传；配置后供应商点「确认盖章」会自动贴入合同 PDF 落款（支持透明 PNG 或白底红章图）"
              />
            </el-form-item>
          </el-col>
          <el-col :span="24"><el-form-item label="备注"><el-input v-model="form.remark" type="textarea" :rows="2" /></el-form-item></el-col>
        </el-row>
      </section-block>

      <section-block v-if="!editId" title="6. 供应商门户账号（可选·新建时开通）" badge="接收合同推送">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="门户账号"><el-input v-model="form.portalAccount" placeholder="开通后供应商可登录 H5 处理合同" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="初始密码" prop="portalPassword"><el-input v-model="form.portalPassword" placeholder="至少 8 位，含字母和数字" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label=" "><span style="color:#999;font-size:13px">未开通账号的工厂，合同无法推送门户</span></el-form-item></el-col>
        </el-row>
      </section-block>
    </el-form>
  </div>
</template>

<script setup lang="ts">
import { dateOrNull, txt } from '@/utils/clearable';
import { ref, reactive, computed, onMounted, h } from 'vue';
import { droppedButFilledRows, droppedMessage } from '@/utils/lineCheck';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import type { FormInstance, FormRules } from 'element-plus';
import { Back, Check, Plus, Minus, CopyDocument } from '@element-plus/icons-vue';
import { factoryApi } from '@/api/factory';
import FileUpload from '@/components/FileUpload.vue';
import { todayStr } from '@/utils/format';
import { FACTORY_TYPE_LABEL } from '@i9/types';
import { PROVINCES, PROVINCE_CITIES } from '@/constants/regions';

// 轻量分区容器组件
const SectionBlock = (props: { title: string; badge?: string }, { slots }: any) =>
  h('div', { class: 'section-block' }, [
    h('div', { class: 'section-head' }, [
      h('span', { class: 'section-title' }, props.title),
      props.badge ? h('span', { class: 'section-badge' }, props.badge) : null,
    ]),
    h('div', { class: 'section-body' }, slots.default?.()),
  ]);

const route = useRoute();
const router = useRouter();
const readonly = computed(() => !!route.meta.readonly);
const editId = computed(() => (route.params.id ? Number(route.params.id) : null));
const modeLabel = computed(() => (readonly.value ? '查看' : editId.value ? '编辑' : '新建'));

const provinces = PROVINCES;
const factoryTypes = Object.entries(FACTORY_TYPE_LABEL).map(([value, label]) => ({ value, label }));

const emptyContact = () => ({ name: '', department: '', title: '', phone: '', mobile: '', email: '', remark: '' });
const form = reactive<any>({
  factoryNo: '', displayNo: '', type: '', extraTypes: [], canInvoice: true, name: '', province: '', city: '',
  // 本地日期（B097）：toISOString 是 UTC 日期，早 8 点前建的工厂开发时间会是昨天
  address: '', businessScope: '', grade: '', developDate: todayStr(),
  bankName: '', bankAccount: '', taxNo: '', invoicePhone: '', invoiceAddress: '',
  bankName2: '', bankAccount2: '', taxNo2: '', invoicePhone2: '', invoiceAddress2: '',
  legalRep: '', registeredCapital: '', establishedDate: '', annualSales: '',
  representativeCustomers: '', qualityCerts: '', remark: '', sealUrl: '',
  portalAccount: '', portalPassword: '',
  contacts: [emptyContact()],
});

const cityOptions = computed(() => PROVINCE_CITIES[form.province] ?? []);
// 联系人姓名：默认取联系人首行（派生），可直接填写（写回首行，无联系人自动补一行）——与电话同款
const mainContactName = computed({
  get: () => form.contacts[0]?.name ?? '',
  set: (v: string) => {
    if (!form.contacts.length) form.contacts.push(emptyContact());
    form.contacts[0].name = v;
  },
});
// 联系人电话：默认取联系人首行（只读派生），但可直接填写（写回首行联系人，无联系人自动补一行）
const mainContactPhone = computed({
  get: () => form.contacts[0]?.phone || form.contacts[0]?.mobile || '',
  set: (v: string) => {
    if (!form.contacts.length) form.contacts.push(emptyContact());
    form.contacts[0].phone = v;
  },
});

const formRef = ref<FormInstance>();
const saving = ref(false);
const selectedContacts = ref<any[]>([]);
const PORTAL_PWD = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;
const rules: FormRules = {
  name: [{ required: true, message: '请输入厂商名称', trigger: 'blur' }],
  type: [{ required: true, message: '请选择工厂类型', trigger: 'change' }],
  // 与后端 B045 同一条规则（STRONG_PASSWORD）：原来页面不拦，填 123456 要等整张档案提交才被后端 400 退回
  portalPassword: [{
    validator: (_r, v, cb) => (!v || editId.value || PORTAL_PWD.test(v) ? cb() : cb(new Error('至少 8 位，且须同时包含字母和数字'))),
    trigger: 'blur',
  }],
};

function onProvinceChange() {
  if (form.city && !cityOptions.value.includes(form.city)) form.city = '';
}
function addContact() { form.contacts.push(emptyContact()); }
function removeContacts() {
  form.contacts = form.contacts.filter((c: any) => !selectedContacts.value.includes(c));
  if (!form.contacts.length) form.contacts.push(emptyContact());
}

// 详情回显;asCopy=复制为新建时编号留空(保存后系统生成新编号)
function applyDetail(d: any, asCopy = false) {
  Object.assign(form, {
    factoryNo: asCopy ? '' : d.factory_no, displayNo: asCopy ? '' : d.display_no || '', type: d.type, extraTypes: d.extra_types ? String(d.extra_types).split(',').filter(Boolean) : [], canInvoice: d.can_invoice !== 0, name: d.name,
    province: d.province ?? '', city: d.city ?? '', address: d.address ?? '',
    businessScope: d.business_scope ?? '', grade: d.grade ?? '', developDate: d.develop_date ?? '',
    bankName: d.bank_name ?? '', bankAccount: d.bank_account ?? '', taxNo: d.tax_no ?? '',
    invoicePhone: d.invoice_phone ?? '', invoiceAddress: d.invoice_address ?? '',
    bankName2: d.bank_name2 ?? '', bankAccount2: d.bank_account2 ?? '', taxNo2: d.tax_no2 ?? '',
    invoicePhone2: d.invoice_phone2 ?? '', invoiceAddress2: d.invoice_address2 ?? '',
    legalRep: d.legal_rep ?? '', registeredCapital: d.registered_capital ?? '',
    establishedDate: d.established_date ?? '', annualSales: d.annual_sales ?? '',
    representativeCustomers: d.representative_customers ?? '', qualityCerts: d.quality_certs ?? '',
    remark: d.remark ?? '', sealUrl: d.seal_url ?? '',
    contacts: (d.contacts?.length ? d.contacts.map((c: any) => ({
      name: c.name ?? '', department: c.department ?? '', title: c.title ?? '',
      phone: c.phone ?? '', mobile: c.mobile ?? '', email: c.email ?? '', remark: c.remark ?? '',
    })) : [emptyContact()]),
  });
}

async function load() {
  if (editId.value) {
    const res: any = await factoryApi.get(editId.value);
    applyDetail(res.data ?? res);
    return;
  }
  // 复制为新建(/new?copy_from=):同组件复用时表单数据本就在,整页重挂载(router-view 带 :key)时在此重新载入源数据
  if (route.query.copy_from) {
    const res: any = await factoryApi.get(Number(route.query.copy_from));
    applyDetail(res.data ?? res, true);
  }
}

function buildDto() {
  // 联系人里「填了部门/邮箱却没填姓名手机」的行，下面的 filter 会静默丢掉（8-26 深度审查）
  const dropWarn = droppedMessage('联系人',
    droppedButFilledRows(form.contacts as any[], (c: any) => !!(c.name || c.mobile || c.phone),
      ['department', 'gender', 'title', 'mobile1', 'mobile2', 'email', 'remark', 'wechat']),
    '缺姓名/手机/电话');
  if (dropWarn) { ElMessage.error(dropWarn); return null; }

  const num = (v: any) => (v === '' || v == null ? undefined : Number(v));
  return {
    type: form.type, extraTypes: form.extraTypes ?? [], canInvoice: form.canInvoice, name: form.name,
    displayNo: (form.displayNo || '').trim().toUpperCase(), sealUrl: txt(form.sealUrl),
    province: txt(form.province), city: txt(form.city),
    address: txt(form.address), businessScope: txt(form.businessScope),
    developDate: dateOrNull(form.developDate),
    bankName: txt(form.bankName), bankAccount: txt(form.bankAccount),
    taxNo: txt(form.taxNo), invoicePhone: txt(form.invoicePhone),
    invoiceAddress: txt(form.invoiceAddress),
    bankName2: txt(form.bankName2), bankAccount2: txt(form.bankAccount2),
    taxNo2: txt(form.taxNo2), invoicePhone2: txt(form.invoicePhone2),
    invoiceAddress2: txt(form.invoiceAddress2),
    // 数字清空要发 null 才清得掉（B100 同类）：后端 `dto.x !== undefined` 才写，发 undefined = 不改。
    // factory.registered_capital / annual_sales 都是 nullable，DTO 上 @IsOptional 对 null 同样放行
    legalRep: txt(form.legalRep), registeredCapital: num(form.registeredCapital) ?? null,
    establishedDate: dateOrNull(form.establishedDate), annualSales: num(form.annualSales) ?? null,
    representativeCustomers: txt(form.representativeCustomers),
    qualityCerts: txt(form.qualityCerts), remark: txt(form.remark),
    // 门户账号仅新建时开通（编辑不重置）
    portalAccount: !editId.value ? (form.portalAccount || undefined) : undefined,
    portalPassword: !editId.value ? (form.portalPassword || undefined) : undefined,
    // 关键字段全空的整行会被丢掉——空行丢掉是对的，但「填了部门/邮箱却没填姓名手机」
    // 是人没填完，静默扔掉等于丢数据（8-26 深度审查，与客户页同因）
    contacts: form.contacts.filter((c: any) => c.name || c.mobile || c.phone),
  };
}

async function save() {
  if (saving.value) return;
  try { await formRef.value?.validate(); } catch { return; }
  const dto = buildDto();
  if (!dto) return;
  if (!dto.contacts.length) { ElMessage.error('必须输入至少一个联系人'); return; }
  saving.value = true;
  try {
    if (editId.value) {
      await factoryApi.update(editId.value, dto as any);
      ElMessage.success('更新成功');
    } else {
      await factoryApi.create(dto as any);
      ElMessage.success('创建成功');
    }
    router.push({ name: 'Factories' });
  } catch { /* 拦截器已提示 */ }
  finally {
    saving.value = false;
  }
}

function goBack() { router.push({ name: 'Factories' }); }
onMounted(load);

// 编辑/查看页复制(设计稿 §编辑页工具栏):跳 /new?copy_from=,当前数据载为新建(编号留空由系统生成)。
// 查看态路径是 /:id/view,原先正则只匹配 /edit$ 导致查看页复制静默无效。
function copyAsNew() {
  form.factoryNo = ''; form.displayNo = '';
  ElMessage.info('已复制当前数据为新建,保存后生成新编号');
  router.replace({
    path: router.currentRoute.value.path.replace(/\/\d+\/(edit|view)$/, '/new'),
    query: { copy_from: String(editId.value) },
  });
}
</script>

<style scoped>
.edit-page { padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.toolbar { position: sticky; top: 0; z-index: 5; display: flex; justify-content: space-between; align-items: center;
  background: var(--el-bg-color); padding: 10px 14px; border: 1px solid var(--el-border-color-light); border-radius: 6px; }
.title-wrap { display: flex; align-items: center; gap: 10px; }
.title { font-size: 16px; font-weight: 600; color: #1E3A5F; }
.form-body { display: flex; flex-direction: column; gap: 14px; }
:deep(.section-block) { border: 1px solid var(--el-border-color-light); border-radius: 6px; overflow: hidden; }
:deep(.section-head) { display: flex; align-items: center; gap: 8px; padding: 8px 14px;
  background: #F5EDDC; border-bottom: 1px solid var(--el-border-color-light); }
:deep(.section-title) { font-weight: 600; color: #1E3A5F; }
:deep(.section-badge) { font-size: 13px; color: #C8901E; background: #fff; padding: 1px 8px; border-radius: 10px; }
:deep(.section-body) { padding: 14px; }
.subtable-ops { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.subtable-ops .hint { font-size: 13px; color: var(--el-text-color-secondary); margin-left: auto; }
</style>
