<template>
  <div class="edit-page">
    <div class="toolbar">
      <div class="title-wrap">
        <el-button link :icon="Back" @click="goBack">返回</el-button>
        <span class="title">客户资料 · {{ modeLabel }}</span>
        <!-- 客户资料属机密单据(设计稿 01),与列表页「加密」列口径一致 -->
        <el-tag size="small" type="danger" effect="plain">机密</el-tag>
        <el-tag v-if="form.customerNo" size="small" type="primary">{{ form.customerNo }}</el-tag>
      </div>
      <div class="ops">
        <el-button v-if="!readonly" type="primary" :icon="Check" :loading="saving" @click="save">保存</el-button>
        <el-button v-if="editId" :icon="CopyDocument" @click="copyAsNew">复制为新建</el-button>
      </div>
    </div>

    <el-form ref="formRef" scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" :model="form" :rules="rules" label-width="104px" :disabled="readonly" class="form-body">
      <!-- 1. 主要信息 -->
      <section-block title="1. 主要信息" badge="21 字段">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="客户名称" prop="name"><el-input v-model="form.name" placeholder="不可与已有客户重复" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item label="客户类型" prop="type" required>
              <!-- #221：同一客户可同时是中间商与最终买家，用复选映射为 MIDDLEMAN / BUYER / BOTH -->
              <el-checkbox-group v-model="selectedTypes">
                <el-checkbox value="MIDDLEMAN">中间商</el-checkbox>
                <el-checkbox value="BUYER">最终买家</el-checkbox>
              </el-checkbox-group>
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="客户编号"><el-input v-model="form.customerNo" placeholder="保存后自动生成 CN001" readonly /></el-form-item></el-col>
          <el-col v-if="form.type === 'BUYER' || form.type === 'BOTH'" :span="16">
            <!-- 别加回 required：el-form-item 的 required 属性会自绑一条必填规则，
                 报出 "relatedMiddleman is required"——7-27 摘 rules 时漏了它，等于放宽没生效
                 （2026-08-04 daisy 反馈：直接客户没有中间商，被这条挡住整个客户存不了） -->
            <el-form-item label="关联中间商" prop="relatedMiddleman">
              <el-select v-model="middlemanIds" multiple filterable placeholder="选择归属的中间商" style="width:100%" class="highlight-field">
                <el-option v-for="m in availableMiddlemen" :key="m.id" :label="`${m.customer_no ?? m.customerNo} · ${m.name}`" :value="String(m.id)" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="贸易国别">
              <DictField v-model="form.tradeCountry" type="trade_country" placeholder="请选择(可自填累积)" />
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="国家区域"><el-input v-model="form.countryRegion" readonly placeholder="随贸易国别自动带出" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="所在城市"><el-input v-model="form.city" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="公司主页"><el-input v-model="form.homepage" placeholder="https://" /></el-form-item></el-col>
          <el-col :span="16"><el-form-item label="详细地址"><el-input v-model="form.address" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="价格条款"><DictField v-model="form.priceTerms" type="price_terms" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="结汇方式"><DictField v-model="form.settlementMethod" type="settlement_method" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="信用等级"><el-select v-model="form.grade" clearable placeholder="请选择" style="width:100%"><el-option label="A级" value="A" /><el-option label="B级" value="B" /><el-option label="C级" value="C" /></el-select></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="合作等级"><DictField v-model="form.cooperationLevel" type="cooperation_level" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="客户来源"><DictField v-model="form.customerSource" type="customer_source" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="付款期限"><el-input v-model="form.paymentDays" type="number"><template #append>天</template></el-input></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="外销员"><el-input v-model="form.salesperson" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="开发时间"><el-date-picker v-model="form.developDate" type="date" value-format="YYYY-MM-DD" style="width:100%" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="币种"><el-input v-model="form.currency" placeholder="USD" /></el-form-item></el-col>
          <el-col :span="24"><el-form-item label="业务范围"><el-input v-model="form.businessScope" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="备用字段1"><el-input v-model="form.spare1" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="备用字段2"><el-input v-model="form.spare2" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="备用字段3"><el-input v-model="form.spare3" /></el-form-item></el-col>
        </el-row>
      </section-block>

      <!-- 联系人子表 -->
      <section-block title="▸ 明细表：联系人" badge="10 列">
        <subtable-ops :disabled="readonly" :can-del="!!selContacts.length" @add="addRow('contacts')" @del="delRow('contacts', selContacts)" hint="出货/结汇/快件单据均取此表" />
        <el-table :data="form.contacts" size="small" border @selection-change="(v: any[]) => selContacts = v">
          <el-table-column type="selection" width="40" />
          <el-table-column label="姓名" min-width="100"><template #default="{ row }"><el-input v-model="row.name" size="small" /></template></el-table-column>
          <el-table-column label="部门" width="110"><template #default="{ row }"><DictField v-model="row.department" type="department" size="small" /></template></el-table-column>
          <el-table-column label="性别" width="80"><template #default="{ row }"><el-select v-model="row.gender" size="small" clearable style="width:100%"><el-option label="男" value="M" /><el-option label="女" value="F" /></el-select></template></el-table-column>
          <el-table-column label="职务" width="110"><template #default="{ row }"><DictField v-model="row.title" type="title" size="small" /></template></el-table-column>
          <el-table-column label="电话号码" width="130"><template #default="{ row }"><el-input v-model="row.phone" size="small" /></template></el-table-column>
          <el-table-column label="手机号码" width="120"><template #default="{ row }"><el-input v-model="row.mobile" size="small" /></template></el-table-column>
          <el-table-column label="手机(1)" width="120"><template #default="{ row }"><el-input v-model="row.mobile1" size="small" /></template></el-table-column>
          <el-table-column label="手机(2)" width="120"><template #default="{ row }"><el-input v-model="row.mobile2" size="small" /></template></el-table-column>
          <el-table-column label="电子邮件" min-width="160"><template #default="{ row }"><el-input v-model="row.email" size="small"><template #append><el-button :disabled="!row.email" size="small" @click="mailTo(row.email)">发邮件</el-button></template></el-input></template></el-table-column>
          <el-table-column label="备注" min-width="110"><template #default="{ row }"><el-input v-model="row.remark" size="small" /></template></el-table-column>
        </el-table>
      </section-block>

      <!-- 开户银行子表 -->
      <section-block title="▸ 明细表：开户银行" badge="7 列">
        <subtable-ops :disabled="readonly" :can-del="!!selBanks.length" @add="addRow('banks')" @del="delRow('banks', selBanks)" hint="开户名称自动=客户名称" />
        <el-table :data="form.banks" size="small" border @selection-change="(v: any[]) => selBanks = v">
          <el-table-column type="selection" width="40" />
          <el-table-column label="开户名称" min-width="140"><template #default="{ row }"><el-input v-model="row.accountName" size="small" :placeholder="form.name" /></template></el-table-column>
          <el-table-column label="开户银行" min-width="140"><template #default="{ row }"><el-input v-model="row.bankName" size="small" /></template></el-table-column>
          <el-table-column label="银行账号" min-width="150"><template #default="{ row }"><el-input v-model="row.bankAccount" size="small" /></template></el-table-column>
          <el-table-column label="银行地址" min-width="140"><template #default="{ row }"><el-input v-model="row.bankAddress" size="small" /></template></el-table-column>
          <el-table-column label="币种" width="100"><template #default="{ row }"><el-input v-model="row.currency" size="small" placeholder="USD/CNY" /></template></el-table-column>
          <el-table-column label="SWIFT" width="120"><template #default="{ row }"><el-input v-model="row.swiftCode" size="small" /></template></el-table-column>
          <el-table-column label="备注" min-width="110"><template #default="{ row }"><el-input v-model="row.remark" size="small" /></template></el-table-column>
        </el-table>
      </section-block>

      <!-- 快件账号子表 -->
      <section-block title="明细表：快件账号" badge="4 列">
        <subtable-ops :disabled="readonly" :can-del="!!selExpress.length" @add="addRow('expresses')" @del="delRow('expresses', selExpress)" hint="快件公司来自工厂资料" />
        <el-table :data="form.expresses" size="small" border @selection-change="(v: any[]) => selExpress = v">
          <el-table-column type="selection" width="40" />
          <el-table-column label="快件公司" min-width="180"><template #default="{ row }"><el-select v-model="row.company" size="small" allow-create filterable clearable style="width:100%"><el-option v-for="f in forwarders" :key="f" :label="f" :value="f" /></el-select></template></el-table-column>
          <el-table-column label="账号" min-width="150"><template #default="{ row }"><el-input v-model="row.account" size="small" /></template></el-table-column>
          <el-table-column label="付款方式" width="120"><template #default="{ row }"><el-select v-model="row.payMethod" size="small" clearable style="width:100%"><el-option label="到付" value="到付" /><el-option label="预付" value="预付" /></el-select></template></el-table-column>
          <el-table-column label="备注" min-width="140"><template #default="{ row }"><el-input v-model="row.remark" size="small" /></template></el-table-column>
        </el-table>
      </section-block>

      <!-- 收货地址与唛头 -->
      <section-block title="收货地址与唛头" badge="5 字段">
        <el-form-item label="收货地址"><el-input v-model="form.deliveryAddress" type="textarea" :rows="2" /></el-form-item>
        <el-row :gutter="16">
          <el-col :span="12"><el-form-item label="正面唛头"><el-input v-model="form.frontMark" type="textarea" :rows="2" /></el-form-item></el-col>
          <el-col :span="12"><el-form-item label="侧面唛头"><el-input v-model="form.sideMark" type="textarea" :rows="2" /></el-form-item></el-col>
          <el-col :span="12"><el-form-item label="内盒文字"><el-input v-model="form.innerBoxText" type="textarea" :rows="2" /></el-form-item></el-col>
          <el-col :span="12"><el-form-item label="客户备注"><el-input v-model="form.customerRemark" type="textarea" :rows="2" /></el-form-item></el-col>
          <el-col :span="12"><el-form-item label="默认佣金率%"><el-input-number v-model="form.commissionRate" :min="0" :max="100" :precision="2" :controls="false" placeholder="新建报价时自动带出" style="width:100%" /></el-form-item></el-col>
        </el-row>
      </section-block>

      <!-- #76 qiao：报关、清关单据上的客户抬头。她的客户名单里是「全称 + 多行英文地址 + 税号」，
           税号各国叫法不同（巴西 CNPJ、乌拉圭 RUT、阿根廷 CUIT），连前缀原样填 -->
      <section-block title="单据抬头（报关 / 清关用）" badge="5 字段">
        <el-row :gutter="16">
          <el-col :span="12"><el-form-item label="英文全称"><el-input v-model="form.legalName" maxlength="200" placeholder="如 FASHION BUSINESS COMERCIO DE ROUPAS LTDA" /></el-form-item></el-col>
          <el-col :span="12"><el-form-item label="税号"><el-input v-model="form.taxId" maxlength="100" placeholder="连前缀原样填，如 CNPJ 17.574.231/0029-02" /></el-form-item></el-col>
          <el-col :span="24"><el-form-item label="英文正式地址"><el-input v-model="form.legalAddress" type="textarea" :rows="3" maxlength="2000" placeholder="可多行，按单据上要显示的样子换行" /></el-form-item></el-col>
          <el-col :span="12">
            <el-form-item label="收货人">
              <el-input v-model="form.consignee" type="textarea" :rows="4" maxlength="2000" placeholder="CONSIGNEE，可多行" />
              <el-button v-if="canCopyHeaderToConsignee && !readonly" link type="primary" size="small" @click="copyHeaderToConsignee">照抄全称、地址、税号</el-button>
            </el-form-item>
          </el-col>
          <el-col :span="12"><el-form-item label="通知方"><el-input v-model="form.notifyParty" type="textarea" :rows="4" maxlength="2000" placeholder="NOTIFY PARTY，可多行" /></el-form-item></el-col>
        </el-row>
      </section-block>
    </el-form>
  </div>
</template>

<script setup lang="ts">
import { dateOrNull, txt } from '@/utils/clearable';
import { errToast } from '@/api';
import { ref, reactive, computed, onMounted, watch, h } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import type { FormInstance, FormRules } from 'element-plus';
import { Back, Check, Plus, Minus, CopyDocument } from '@element-plus/icons-vue';
import { ElButton, ElSelect, ElOption } from 'element-plus';
import { customerApi } from '@/api/customer';
import { todayStr } from '@/utils/format';
import DictField from '@/components/DictSelect.vue';
import { useAuthStore } from '@/stores/auth';
import { factoryApi } from '@/api/factory';
import {
  TRADE_COUNTRIES, COUNTRY_REGION, DICT_PRICE_TERMS, DICT_SETTLEMENT,
  DICT_COOPERATION, DICT_CUSTOMER_SOURCE, DICT_DEPARTMENT, DICT_TITLE,
} from '@/constants/regions';

const SectionBlock = (props: { title: string; badge?: string }, { slots }: any) =>
  h('div', { class: 'section-block' }, [
    h('div', { class: 'section-head' }, [
      h('span', { class: 'section-title' }, props.title),
      props.badge ? h('span', { class: 'section-badge' }, props.badge) : null,
    ]),
    h('div', { class: 'section-body' }, slots.default?.()),
  ]);

const SubtableOps = (props: any, { emit }: any) =>
  h('div', { class: 'subtable-ops' }, [
    h(ElButton, { size: 'small', icon: Plus, disabled: props.disabled, onClick: () => emit('add') }, () => '新增行'),
    h(ElButton, { size: 'small', icon: Minus, disabled: props.disabled || !props.canDel, onClick: () => emit('del') }, () => '删除'),
    props.hint ? h('span', { class: 'hint' }, props.hint) : null,
  ]);

const DictSelect = (props: any, { emit }: any) =>
  h(ElSelect, {
    modelValue: props.modelValue, filterable: true, clearable: true, allowCreate: true,
    placeholder: '点击选择', style: 'width:100%', 'onUpdate:modelValue': (v: any) => emit('update:modelValue', v),
  }, () => (props.options ?? []).map((o: string) => h(ElOption, { key: o, label: o, value: o })));

const route = useRoute();
const router = useRouter();
const readonly = computed(() => !!route.meta.readonly);
const editId = computed(() => (route.params.id ? Number(route.params.id) : null));
const modeLabel = computed(() => (readonly.value ? '查看' : editId.value ? '编辑' : '新建'));

const tradeCountries = TRADE_COUNTRIES;
const dictPriceTerms = DICT_PRICE_TERMS, dictSettlement = DICT_SETTLEMENT, dictCooperation = DICT_COOPERATION;
const dictSource = DICT_CUSTOMER_SOURCE, dictDept = DICT_DEPARTMENT, dictTitle = DICT_TITLE;

import { droppedButFilledRows, droppedMessage } from '@/utils/lineCheck';

const emptyContact = () => ({ name: '', department: '', gender: '', title: '', phone: '', mobile: '', mobile1: '', mobile2: '', email: '', remark: '' });
const emptyBank = () => ({ accountName: '', bankName: '', bankAccount: '', bankAddress: '', currency: '', swiftCode: '', remark: '' });
const emptyExpress = () => ({ company: '', account: '', payMethod: '', remark: '' });

const authStore = useAuthStore();
const form = reactive<any>({
  customerNo: '', name: '', type: '', relatedMiddleman: '', tradeCountry: '', countryRegion: '',
  city: '', homepage: '', address: '', priceTerms: '', settlementMethod: '', grade: '',
  cooperationLevel: '', customerSource: '', paymentDays: '', businessScope: '', salesperson: authStore.realName || '',
  // 本地日期（B097）：toISOString 是 UTC 日期，早 8 点前建的客户开发时间会是昨天
  developDate: todayStr(), currency: 'USD', spare1: '', spare2: '', spare3: '',
  deliveryAddress: '', frontMark: '', sideMark: '', innerBoxText: '', customerRemark: '', commissionRate: undefined as number | undefined,
  legalName: '', legalAddress: '', taxId: '', consignee: '', notifyParty: '',
  contacts: [emptyContact()], banks: [emptyBank()], expresses: [emptyExpress()],
});

const middlemen = ref<any[]>([]);
const availableMiddlemen = computed(() => middlemen.value.filter((m) => !editId.value || Number(m.id) !== editId.value));
const forwarders = ref<string[]>([]);
const selectedTypes = computed<string[]>({
  get: () => (form.type === 'BOTH' ? ['MIDDLEMAN', 'BUYER'] : form.type ? [form.type] : []),
  set: (vals: string[]) => {
    const hasM = vals.includes('MIDDLEMAN');
    const hasB = vals.includes('BUYER');
    form.type = hasM && hasB ? 'BOTH' : hasM ? 'MIDDLEMAN' : hasB ? 'BUYER' : '';
    onTypeChange();
  },
});
const middlemanIds = computed({
  get: () => (form.relatedMiddleman ? String(form.relatedMiddleman).split(',').filter(Boolean) : []),
  set: (v: string[]) => { form.relatedMiddleman = v.join(','); },
});

const formRef = ref<FormInstance>();
const saving = ref(false);
const selContacts = ref<any[]>([]); const selBanks = ref<any[]>([]); const selExpress = ref<any[]>([]);
const rules: FormRules = {
  // 名称必填：此前前端不拦，空名称发到后端（2026-09-21 Helen 撞到「客户名称不能为空」）
  name: [{ required: true, whitespace: true, message: '请填写客户名称', trigger: 'blur' }],
  type: [{ required: true, message: '请选择客户类型', trigger: 'change' }],
  // 关联中间商不再强制（用户反馈：直接客户没有中间商，选不到也无法手填，导致整个客户存不了）
};

function onTypeChange() { if (form.type !== 'BUYER' && form.type !== 'BOTH') form.relatedMiddleman = ''; }
function openUrl(u: string) { if (u) window.open(/^https?:/.test(u) ? u : 'https://' + u, '_blank'); }
function mailTo(m: string) { if (m) window.location.href = 'mailto:' + m; }
watch(() => form.tradeCountry, () => { form.countryRegion = COUNTRY_REGION[form.tradeCountry] ?? form.countryRegion; });

const factories: Record<string, () => any> = { contacts: emptyContact, banks: emptyBank, expresses: emptyExpress };
function addRow(key: string) { form[key].push(factories[key]()); }
function delRow(key: string, sel: any[]) {
  form[key] = form[key].filter((r: any) => !sel.includes(r));
  if (!form[key].length) form[key].push(factories[key]());
}

async function loadRefs() {
  const [ms, fs] = await Promise.all([
    customerApi.list({ page: 1, size: 100, type: 'MIDDLEMAN' }),
    factoryApi.select(),
  ]);
  middlemen.value = (ms as any).data ?? [];
  forwarders.value = (((fs as any).data ?? fs) as any[]).map((f) => f.name);
}

// #76：收货人（CONSIGNEE）多数就是买家自己——空着时一键把全称、地址、税号照抄过去；已经填了就不覆盖
const canCopyHeaderToConsignee = computed(() =>
  !String(form.consignee ?? '').trim() && !!(String(form.legalName ?? '').trim() || String(form.legalAddress ?? '').trim()));
function copyHeaderToConsignee() {
  if (!canCopyHeaderToConsignee.value) return;
  form.consignee = [form.legalName, form.legalAddress, form.taxId].map((v) => String(v ?? '').trim()).filter(Boolean).join('\n');
}

// 详情回显;asCopy=复制为新建时编号留空(保存后系统生成新编号)
function applyDetail(d: any, asCopy = false) {
  Object.assign(form, {
    customerNo: asCopy ? '' : d.customer_no, name: d.name ?? '', type: d.type, relatedMiddleman: d.related_middleman ?? '',
    tradeCountry: d.trade_country ?? '', countryRegion: d.country_region ?? '', city: d.city ?? '',
    homepage: d.homepage ?? '', address: d.address ?? '', priceTerms: d.price_terms ?? '',
    settlementMethod: d.settlement_method ?? '', grade: d.grade ?? '', cooperationLevel: d.cooperation_level ?? '',
    customerSource: d.customer_source ?? '', paymentDays: d.payment_days ?? '', businessScope: d.business_scope ?? '',
    salesperson: d.salesperson ?? '', developDate: d.develop_date ?? '', currency: d.currency ?? 'USD',
    spare1: d.spare1 ?? '', spare2: d.spare2 ?? '', spare3: d.spare3 ?? '',
    deliveryAddress: d.delivery_address ?? '', frontMark: d.front_mark ?? '', sideMark: d.side_mark ?? '',
    innerBoxText: d.inner_box_text ?? '', customerRemark: d.customer_remark ?? '', commissionRate: d.commission_rate != null ? +d.commission_rate : undefined,
    legalName: d.legal_name ?? '', legalAddress: d.legal_address ?? '', taxId: d.tax_id ?? '',
    consignee: d.consignee ?? '', notifyParty: d.notify_party ?? '',
    contacts: d.contacts?.length ? d.contacts : [emptyContact()],
    // 子表回显:接口返回 snake_case(entity 列),表单/DTO 用 camelCase。
    // 多词字段(account_name/bank_name/pay_method…)必须映射,否则回显为空且保存时被 clean() 过滤掉→清空子表。
    banks: d.banks?.length ? d.banks.map((b: any) => ({
      accountName: b.account_name ?? '', bankName: b.bank_name ?? '', bankAccount: b.bank_account ?? '',
      bankAddress: b.bank_address ?? '', currency: b.currency ?? '', swiftCode: b.swift_code ?? '', remark: b.remark ?? '',
    })) : [emptyBank()],
    expresses: d.expresses?.length ? d.expresses.map((e: any) => ({
      company: e.company ?? '', account: e.account ?? '', payMethod: e.pay_method ?? '', remark: e.remark ?? '',
    })) : [emptyExpress()],
  });
}

async function load() {
  if (editId.value) {
    const res: any = await customerApi.get(editId.value);
    applyDetail(res.data ?? res);
    return;
  }
  // 复制为新建(/new?copy_from=):同组件复用时表单数据本就在,整页重挂载(router-view 带 :key)时在此重新载入源数据
  if (route.query.copy_from) {
    const res: any = await customerApi.get(Number(route.query.copy_from));
    applyDetail(res.data ?? res, true);
  }
}

function buildDto() {
  const num = (v: any) => (v === '' || v == null ? undefined : Number(v));
  const clean = (arr: any[], keyFields: string[]) => arr.filter((r) => keyFields.some((k) => r[k]));
  // 保存时 clean() 会把"关键字段全空"的整行丢掉。空行丢掉是对的（表单自动补占位行），
  // 但「填了部门/邮箱/SWIFT 却没填姓名或银行名」是人没填完，静默扔掉等于丢数据。
  // 同类问题一周内已在合同货物明细、报价明细、样衣材料上各踩一次（8-26 深度审查查出本处）。
  const dropWarn =
    droppedMessage('联系人', droppedButFilledRows(form.contacts, (r: any) => !!(r.name || r.mobile || r.phone),
      ['department', 'gender', 'title', 'mobile1', 'mobile2', 'email', 'remark']), '缺姓名/手机/电话')
    ?? droppedMessage('银行账户', droppedButFilledRows(form.banks, (r: any) => !!(r.bankName || r.bankAccount || r.accountName),
      ['bankAddress', 'currency', 'swiftCode', 'remark']), '缺银行名称/账号/户名')
    ?? droppedMessage('快递账号', droppedButFilledRows(form.expresses, (r: any) => !!(r.company || r.account),
      ['payMethod', 'remark']), '缺快递公司/账号');
  if (dropWarn) { ElMessage.error(dropWarn); return null; }
  return {
    name: form.name || undefined, type: form.type, relatedMiddleman: txt(form.relatedMiddleman),
    tradeCountry: txt(form.tradeCountry), countryRegion: txt(form.countryRegion),
    city: txt(form.city), homepage: txt(form.homepage), address: txt(form.address),
    priceTerms: txt(form.priceTerms), settlementMethod: txt(form.settlementMethod),
    grade: form.grade || undefined, cooperationLevel: txt(form.cooperationLevel),
    // 数字清空要发 null 才清得掉（B100）：后端 mapDto 只在 `!== undefined` 时才写，发 undefined = 不改。
    // customer.payment_days / commission_rate 都是 nullable，DTO 上 @IsOptional 对 null 同样放行
    customerSource: txt(form.customerSource), paymentDays: num(form.paymentDays) ?? null,
    businessScope: txt(form.businessScope), salesperson: txt(form.salesperson),
    developDate: dateOrNull(form.developDate), currency: form.currency || undefined,
    spare1: txt(form.spare1), spare2: txt(form.spare2), spare3: txt(form.spare3),
    deliveryAddress: txt(form.deliveryAddress), frontMark: txt(form.frontMark),
    sideMark: txt(form.sideMark), innerBoxText: txt(form.innerBoxText),
    customerRemark: txt(form.customerRemark),
    // 同 B100：清空「默认佣金率」要真能清掉，否则重开还在、还会继续自动带进报价
    commissionRate: form.commissionRate ?? null,
    legalName: txt(form.legalName), legalAddress: txt(form.legalAddress), taxId: txt(form.taxId),
    consignee: txt(form.consignee), notifyParty: txt(form.notifyParty),
    contacts: clean(form.contacts, ['name', 'mobile', 'phone']),
    banks: clean(form.banks, ['bankName', 'bankAccount', 'accountName']),
    expresses: clean(form.expresses, ['company', 'account']),
  };
}

async function save() {
  if (saving.value) return;
  try { await formRef.value?.validate(); } catch { return; }
  const dto = buildDto();
  if (!dto) return;
  if (!dto.contacts.length) { ElMessage.error('联系人子表不能为空'); return; }
  saving.value = true;
  try {
    if (editId.value) { await customerApi.update(editId.value, dto as any); ElMessage.success('更新成功'); }
    else { await customerApi.create(dto as any); ElMessage.success('创建成功'); }
    router.push({ name: 'Customers' });
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '保存失败');
  } finally {
    saving.value = false;
  }
}
function goBack() { router.push({ name: 'Customers' }); }

// 开户名称留空时随客户名称联动展示
watch(() => form.name, (n) => { form.banks.forEach((b: any) => { if (!b.accountName) b.accountName = ''; }); void n; });

onMounted(async () => { await loadRefs(); await load(); });

// 编辑/查看页复制(设计稿 §编辑页工具栏):跳 /new?copy_from=,当前数据载为新建(编号留空由系统生成)。
// 查看态路径是 /:id/view,原先正则只匹配 /edit$ 导致查看页复制静默无效。
function copyAsNew() {
  form.customerNo = '';
  ElMessage.info('已复制当前数据为新建,保存后生成新编号');
  router.replace({
    path: router.currentRoute.value.path.replace(/\/\d+\/(edit|view)$/, '/new'),
    query: { copy_from: String(editId.value) },
  });
}
</script>

<style scoped>
.edit-page { display: flex; flex-direction: column; gap: 14px; }
.toolbar { position: sticky; top: 0; z-index: 5; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap;
  background: var(--el-bg-color); padding: 10px 14px; border: 1px solid var(--el-border-color-light); border-radius: var(--r-lg); box-shadow: var(--shadow-xs); }
.ops { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ops :deep(.el-button + .el-button) { margin-left: 0; }
.title-wrap { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.title { font-size: 16px; font-weight: 600; color: var(--indigo); }
.form-body { display: flex; flex-direction: column; gap: 14px; }
:deep(.section-block) { background: var(--el-bg-color); border: 1px solid var(--el-border-color-light); border-radius: var(--r-lg); overflow: hidden; box-shadow: var(--shadow-xs); }
:deep(.section-head) { display: flex; align-items: center; gap: 8px; padding: 9px 14px;
  background: var(--linen); border-bottom: 1px solid var(--linen-d); }
:deep(.section-title) { font-weight: 600; color: var(--indigo); }
:deep(.section-badge) { font-size: 12px; color: #8F4A1E; background: #fff; padding: 1px 8px; border-radius: 10px; }
:deep(.section-body) { padding: 14px; }
:deep(.subtable-ops) { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
:deep(.subtable-ops .hint) { font-size: 13px; color: var(--el-text-color-secondary); margin-left: auto; }
:deep(.highlight-field .el-select__wrapper) { box-shadow: 0 0 0 1px #D17A40 inset; }
</style>
