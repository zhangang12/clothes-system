<template>
  <div>
    <el-tabs v-model="tab">
      <!-- ================= 内部用户 ================= -->
      <el-tab-pane label="内部用户" name="users">
        <div class="toolbar">
          <el-button type="primary" :icon="Plus" @click="openCreate">新建用户</el-button>
          <!-- #213：按姓名 / 工号（身份证号）检索；后端 keyword 同时匹配 username/real_name/employee_id_card -->
          <div class="toolbar-search">
            <el-input v-model="keyword" placeholder="按姓名 / 工号搜索" clearable style="width: 220px" @clear="searchUsers" @keyup.enter="searchUsers" />
            <el-button :icon="Search" @click="searchUsers">搜索</el-button>
          </div>
        </div>
        <el-table :data="users" v-loading="loadingU" border stripe>
          <el-table-column prop="id" label="ID" width="60" align="center" />
          <el-table-column prop="username" label="用户名" width="140" />
          <el-table-column prop="real_name" label="姓名" width="110" />
          <!-- #213：工号=身份证号，列表只展示脱敏串（后端 employee_id_card_masked），不落明文 -->
          <el-table-column label="工号（身份证号）" width="190" show-overflow-tooltip>
            <template #default="{ row }">{{ idCardOf(row) }}</template>
          </el-table-column>
          <el-table-column label="角色" width="100">
            <template #default="{ row }"><el-tag size="small" type="primary">{{ roleCn(row.role) }}</el-tag></template>
          </el-table-column>
          <el-table-column label="菜单权限" min-width="130">
            <template #default="{ row }">
              <span v-if="isAdminRole(row.role)" class="muted">全部菜单</span>
              <el-tag v-else-if="row.menu_keys" size="small" type="warning">自定义 {{ row.menu_keys.length }} 项</el-tag>
              <span v-else class="muted">角色默认</span>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="80">
            <template #default="{ row }">
              <el-tag size="small" :type="+row.status ? 'success' : 'info'">{{ +row.status ? '启用' : '停用' }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="创建时间" width="160">
            <template #default="{ row }">{{ fmt(row.created_at) }}</template>
          </el-table-column>
          <el-table-column label="操作" fixed="right" class-name="doc-action-cell" width="142">
            <template #default="{ row }">
              <RowActions :items="employeeActions(row)" :context="row.username" :record-id="row.id" />
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <!-- ================= 供应商门户账号 ================= -->
      <el-tab-pane label="供应商门户账号" name="suppliers">
        <p class="muted tip">供应商账号在首次推送合同给工厂时自动开通（账号=工厂编号）。密码不在页面上展示，请用下方「重置密码」设置后单独告知供应商；此处也可启停账号。</p>
        <el-table :data="suppliers" v-loading="loadingS" border stripe>
          <el-table-column prop="id" label="ID" width="60" align="center" />
          <el-table-column prop="account" label="账号" width="140" />
          <el-table-column label="所属工厂" min-width="200">
            <template #default="{ row }">{{ row.factory_name || (row.factory_id ? '工厂#' + row.factory_id : '—') }}</template>
          </el-table-column>
          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <el-tag size="small" :type="+row.status ? 'success' : 'info'">{{ +row.status ? '启用' : '停用' }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="最后登录" width="160">
            <template #default="{ row }">{{ row.last_login_at ? fmt(row.last_login_at) : '从未登录' }}</template>
          </el-table-column>
          <el-table-column label="操作" fixed="right" class-name="doc-action-cell" width="152">
            <template #default="{ row }">
              <RowActions :items="supplierActions(row)" :context="row.account" :record-id="row.id" />
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <!-- 新建 / 编辑用户 -->
    <el-dialog v-model="editOpen" :title="editRow ? '编辑用户' : '新建用户'" width="560px" @closed="resetForm">
      <el-form ref="formRef" :model="form" :rules="rules" label-width="88px">
        <el-form-item label="用户名" prop="username">
          <el-input v-model="form.username" :disabled="!!editRow" placeholder="字母/数字/下划线，3-50 位" />
        </el-form-item>
        <el-form-item label="姓名" prop="real_name"><el-input v-model="form.real_name" /></el-form-item>
        <!-- #213 工号（身份证号）：仅管理员（严格 ADMIN，主管不开放）可维护；
             新建可直接录入；编辑时留空=不改，另有「清空已填工号」开关（表单里不渲染明文） -->
        <el-form-item v-if="canEditIdCard" label="工号" prop="employee_id_card">
          <el-input v-model="form.employee_id_card" maxlength="18" :disabled="!!editRow && clearIdCard"
            :placeholder="editRow ? '18 位身份证号（末位可为 X）；留空=不修改' : '18 位身份证号（选填，末位可为 X）'"
            @blur="normalizeCardInput" />
          <el-checkbox v-if="editRow && idCardOf(editRow) !== '—'" v-model="clearIdCard" :disabled="saving">
            清空已填工号（保存后该账号不再保留身份证号）
          </el-checkbox>
          <p class="muted id-card-hint">
            <template v-if="editRow">当前工号：{{ idCardOf(editRow) }}；</template>
            仅管理员可维护，列表脱敏展示（如 3201**********1234）。
          </p>
        </el-form-item>
        <el-form-item label="角色" prop="role">
          <el-select v-model="form.role" style="width:100%">
            <el-option v-for="r in roleOptions" :key="r.value" :label="r.label" :value="r.value" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="!editRow" label="初始密码" prop="password">
          <el-input v-model="form.password" type="password" show-password placeholder="≥8 位，含字母和数字" />
        </el-form-item>

        <!-- 账号级菜单权限：管理级角色（ADMIN/SUPERVISOR）恒全菜单无需配置；其余角色默认按岗位，可自定义收敛 -->
        <el-form-item v-if="isAdminRole(form.role)" label="菜单权限">
          <span class="muted">管理员/主管可见全部菜单，无需配置</span>
        </el-form-item>
        <el-form-item v-else label="菜单权限">
          <div class="menu-conf">
            <el-radio-group v-model="menuMode">
              <el-radio value="default">按角色默认（{{ defaultMenuCount }} 项）</el-radio>
              <el-radio value="custom">自定义</el-radio>
            </el-radio-group>
            <div v-if="menuMode === 'custom'" class="menu-grid">
              <el-checkbox
                v-for="m in selectableMenus" :key="m.key"
                :model-value="checkedMenus.includes(m.key)"
                @change="toggleMenu(m.key)"
              >{{ m.label }}</el-checkbox>
            </div>
            <p class="muted" style="margin:4px 0 0">下次登录生效；工作台始终可见</p>
          </div>
        </el-form-item>
      </el-form>
      <el-alert v-if="saveError" :title="saveError" type="error" :closable="false" show-icon style="margin-top: 8px" />
      <template #footer>
        <el-button @click="editOpen = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitForm">保存</el-button>
      </template>
    </el-dialog>

    <!-- 重置密码 -->
    <el-dialog v-model="resetOpen" title="重置密码" width="420px" @closed="resetPwd = ''">
      <el-form label-width="88px">
        <el-form-item label="账号">{{ resetTarget?.username || resetTarget?.account }}</el-form-item>
        <el-form-item label="新密码" required>
          <el-input v-model="resetPwd" type="password" show-password placeholder="≥8 位，含字母和数字" @keyup.enter="submitReset" />
        </el-form-item>
        <p class="muted" style="margin-left:88px">重置后请把新密码告知对方，并提醒其登录后自行修改。</p>
      </el-form>
      <template #footer>
        <el-button @click="resetOpen = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!STRONG.test(resetPwd)" @click="submitReset">确定重置</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import { computed, reactive, ref, onMounted, watch } from 'vue';
import { Plus, Search } from '@element-plus/icons-vue';
import type { FormInstance, FormRules } from 'element-plus';
import { ElMessage, ElMessageBox } from 'element-plus';
import { UserRole, MENU_REGISTRY, ROLE_DEFAULT_MENUS, isAdminRole } from '@i9/types';
import { authApi } from '../../api/auth';
import { isValidIdCard, maskIdCard, normalizeIdCard } from '../../utils/idCard';
import { useAuthStore } from '@/stores/auth';

const STRONG = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;
// 本页仅 ADMIN/SUPERVISOR 可达（路由 meta.menu=accounts + 后端 @Roles 双保险）；
// SUPERVISOR 权限视同 ADMIN（2026-07-22 用户拍板），页内不再区分操作者

const authStore = useAuthStore();
// 工号（身份证号）只有严格 ADMIN 能看/改；SUPERVISOR 虽视同 ADMIN 管账号，但身份证属敏感信息，不放开
const canEditIdCard = computed(() => authStore.role === UserRole.ADMIN);
const tab = ref('users');
const keyword = ref('');
const saveError = ref('');
const users = ref<any[]>([]);
const suppliers = ref<any[]>([]);
const loadingU = ref(false);
const loadingS = ref(false);

const ALL_ROLES = [
  { value: 'ADMIN', label: '管理员' }, { value: 'BUSINESS', label: '业务员' },
  { value: 'FINANCE', label: '财务' }, { value: 'PATTERNMAKER', label: '版师' },
  { value: 'SUPERVISOR', label: '主管' }, { value: 'SAMPLE_MAKER', label: '打样间' },
  { value: 'SHIPPING', label: '船务' },
];
const roleOptions = ALL_ROLES; // SUPERVISOR 权限视同 ADMIN，可指派任意角色
const roleCn = (r: string) => ALL_ROLES.find((x) => x.value === r)?.label ?? r;
const fmt = (d: string) => (d ? new Date(d).toLocaleString('zh-CN') : '');

async function loadUsers() {
  loadingU.value = true;
  try {
    const kw = keyword.value.trim();
    const r: any = await authApi.adminListUsers(kw ? { keyword: kw } : undefined);
    users.value = r.data ?? r ?? [];
  } finally { loadingU.value = false; }
}
function searchUsers() { loadUsers(); }
// 列表工号：优先后端脱敏字段；兜底本地脱敏，任何情况下都不把明文身份证直接渲染进列表
function idCardOf(row: any): string {
  return row?.employee_id_card_masked || maskIdCard(row?.employee_id_card) || '—';
}
function normalizeCardInput() {
  form.employee_id_card = normalizeIdCard(form.employee_id_card);
}
async function loadSuppliers() {
  loadingS.value = true;
  try { const r: any = await authApi.adminListSuppliers(); suppliers.value = r.data ?? r ?? []; }
  finally { loadingS.value = false; }
}

// 新建 / 编辑
const editOpen = ref(false);
const editRow = ref<any>(null);
const saving = ref(false);
const formRef = ref<FormInstance>();
const form = reactive({ username: '', real_name: '', role: 'BUSINESS', password: '', employee_id_card: '' });
const clearIdCard = ref(false);
const rules: FormRules = {
  username: [{ required: true, pattern: /^[A-Za-z0-9_]{3,50}$/, message: '3-50 位，字母/数字/下划线', trigger: 'blur' }],
  real_name: [{ required: true, message: '请输入姓名', trigger: 'blur' }],
  role: [{ required: true, message: '请选择角色', trigger: 'change' }],
  password: [{ required: true, pattern: STRONG, message: '≥8 位且含字母和数字', trigger: 'blur' }],
  employee_id_card: [{
    // 空=不修改（编辑时不清空已有工号）；非空须 18 位、末位可为 X
    validator: (_rule: unknown, value: unknown, callback: (err?: Error) => void) => {
      const v = normalizeIdCard(value);
      if (!v) { callback(); return; }
      callback(isValidIdCard(v) ? undefined : new Error('工号（身份证号）须为 18 位，末位可为 X'));
    },
    trigger: 'blur',
  }],
};

// 勾选「清空」时清掉输入框，避免看起来还能填（后端收到空串即清除）
watch(clearIdCard, (v) => { if (v) form.employee_id_card = ''; });
// ── 菜单权限配置 ──
const menuMode = ref<'default' | 'custom'>('default');
const checkedMenus = ref<string[]>([]);
// 可分配的菜单：adminOnly 项不开放自定义（管理级角色恒全量、服务端强制存 NULL，无需配置）
const selectableMenus = computed(() => MENU_REGISTRY.filter((m) => !m.adminOnly));
const defaultMenuCount = computed(() =>
  (ROLE_DEFAULT_MENUS[form.role as UserRole] ?? ['dashboard']).length);
function toggleMenu(key: string) {
  const i = checkedMenus.value.indexOf(key);
  if (i >= 0) checkedMenus.value.splice(i, 1);
  else checkedMenus.value.push(key);
}

function openCreate() { editRow.value = null; saveError.value = ''; clearIdCard.value = false; editOpen.value = true; }
function openEdit(row: any) {
  editRow.value = row;
  // 工号不回填明文：当前值只在下方以脱敏串提示；输入框留空=不修改（避免只改姓名时覆盖掉已有工号）
  Object.assign(form, { username: row.username, real_name: row.real_name, role: row.role, password: '', employee_id_card: '' });
  menuMode.value = row.menu_keys ? 'custom' : 'default';
  checkedMenus.value = Array.isArray(row.menu_keys) ? [...row.menu_keys] : [];
  saveError.value = '';
  clearIdCard.value = false;
  editOpen.value = true;
}
function resetForm() {
  Object.assign(form, { username: '', real_name: '', role: 'BUSINESS', password: '', employee_id_card: '' });
  menuMode.value = 'default'; checkedMenus.value = [];
  clearIdCard.value = false;
  saveError.value = '';
  formRef.value?.clearValidate();
}
async function submitForm() {
  saveError.value = '';
  if (!(await formRef.value?.validate().catch(() => false))) return;
  // 管理级角色（ADMIN/SUPERVISOR）恒全菜单（服务端强制存 NULL）；其余按配置：默认=null / 自定义=勾选的 key
  const menuKeys = isAdminRole(form.role) ? null : (menuMode.value === 'custom' ? [...checkedMenus.value] : null);
  saving.value = true;
  try {
    if (editRow.value) {
      const dto: { real_name: string; role: string; menuKeys: string[] | null; employee_id_card?: string } = {
        real_name: form.real_name, role: form.role, menuKeys,
      };
      // 管理员可提交三种意图：清空（显式空串）、改号（合法 18 位）、留空不传（保持原值）；非管理员永不传（后端会 403）
      const idCard = normalizeIdCard(form.employee_id_card);
      if (canEditIdCard.value && clearIdCard.value) {
        dto.employee_id_card = '';
      } else if (canEditIdCard.value && idCard) {
        if (!isValidIdCard(idCard)) { ElMessage.warning('工号（身份证号）须为 18 位，末位可为 X'); return; }
        dto.employee_id_card = idCard;
      }
      await authApi.updateUser(editRow.value.id, dto);
      ElMessage.success('已保存（菜单权限下次登录生效）');
    } else {
      const idCard = normalizeIdCard(form.employee_id_card);
      if (canEditIdCard.value && idCard && !isValidIdCard(idCard)) {
        ElMessage.warning('工号（身份证号）须为 18 位，末位可为 X'); return;
      }
      await authApi.createUser({
        username: form.username, real_name: form.real_name, role: form.role, password: form.password, menuKeys,
        ...(canEditIdCard.value && idCard ? { employee_id_card: idCard } : {}),
      });
      ElMessage.success('用户已创建');
    }
    editOpen.value = false; loadUsers();
  } catch (e: any) {
    // 工号唯一性等业务错误：把后端原话留在弹窗里（拦截器另有一条 toast，此处保证弹窗不关、原因可见）
    saveError.value = e?.response?.data?.msg ?? '保存失败，请重试';
  } finally { saving.value = false; }
}

// 重置密码（内部用户 / 供应商共用）
const resetOpen = ref(false);
const resetKind = ref<'user' | 'supplier'>('user');
const resetTarget = ref<any>(null);
const resetPwd = ref('');
function openReset(kind: 'user' | 'supplier', row: any) { resetKind.value = kind; resetTarget.value = row; resetPwd.value = ''; resetOpen.value = true; }
async function submitReset() {
  if (!STRONG.test(resetPwd.value)) return;
  saving.value = true;
  try {
    if (resetKind.value === 'user') await authApi.resetUserPassword(resetTarget.value.id, resetPwd.value);
    else await authApi.resetSupplierPassword(resetTarget.value.id, resetPwd.value);
    ElMessage.success('密码已重置');
    resetOpen.value = false;
  } catch { /* 拦截器已提示 */ } finally { saving.value = false; }
}

async function toggleUser(row: any, status: number) {
  try {
    await ElMessageBox.confirm(`确定${status ? '启用' : '停用'}用户「${row.real_name}」？`, '提示', { type: 'warning' });
  } catch { return; }
  try { await authApi.updateUser(row.id, { status }); ElMessage.success(status ? '已启用' : '已停用'); loadUsers(); }
  catch { /* 拦截器已提示 */ }
}
async function toggleSupplier(row: any, status: number) {
  try {
    await ElMessageBox.confirm(`确定${status ? '启用' : '停用'}供应商账号「${row.account}」？停用后对方无法登录门户。`, '提示', { type: 'warning' });
  } catch { return; }
  try { await authApi.updateSupplier(row.id, status); ElMessage.success(status ? '已启用' : '已停用'); loadSuppliers(); }
  catch { /* 拦截器已提示 */ }
}

onMounted(() => { loadUsers(); loadSuppliers(); });

function employeeActions(row: any): RowAction[] {
  return [
    { label: '编辑', run: () => openEdit(row) },
    { label: '重置密码', run: () => openReset('user', row) },
    { label: +row.status ? '停用' : '启用', danger: !!+row.status, run: () => toggleUser(row, +row.status ? 0 : 1) },
  ];
}

function supplierActions(row: any): RowAction[] {
  return [
    { label: '重置密码', run: () => openReset('supplier', row) },
    { label: +row.status ? '停用' : '启用', danger: !!+row.status, run: () => toggleSupplier(row, +row.status ? 0 : 1) },
  ];
}
</script>

<style scoped>
.toolbar { margin-bottom: 12px; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.toolbar-search { display: inline-flex; gap: 8px; align-items: center; margin-left: auto; }
.muted { color: var(--gray-5, #6F7178); font-size: 13px; }
.id-card-hint { margin: 4px 0 0; line-height: 1.5; }
.tip { margin: 0 0 12px; }
.menu-conf { width: 100%; }
.menu-grid { display: grid; grid-template-columns: repeat(3, 1fr); margin-top: 6px; padding: 8px 10px; background: var(--el-fill-color-light); border-radius: 8px; }
</style>
