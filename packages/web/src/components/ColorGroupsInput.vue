<template>
  <div class="color-groups">
    <span v-for="(g, gi) in groups" :key="gi" class="cg-item">
      <el-input :model-value="g" size="small" :disabled="disabled" :placeholder="`色组${gi + 1}`"
        @update:model-value="(v: string) => setGroup(gi, v)" />
      <el-button v-if="!disabled && groups.length > 1" link size="small" class="cg-x" title="删除这个色组" @click="removeGroup(gi)">✕</el-button>
    </span>
    <el-button v-if="!disabled" link size="small" class="cg-add" @click="groups.push('')">＋色组</el-button>
  </div>
</template>

<script setup lang="ts">
// 色组格（#168 YSM：「样衣明细中有颜色分组，现在报价从样衣带入后颜色不分组」）。
// 口径照搬样衣编辑页：库里仍是一个逗号串（报价 quote_item.color 与样衣 sample_material.colors 同宽 200），
// 界面按 [，,] 拆成一组一格、用全角逗号拼回去，所以粘贴/导入/从样衣导入/保存都不用改。
// 色组数组只放在本组件里，不挂到行上——行对象会原样进草稿和复制行，多一个键就得处处记得剔掉。
import { ref, watch } from 'vue';
import { splitColorGroups } from '@/utils/colorGroups';

const props = withDefaults(defineProps<{ modelValue?: string | null; disabled?: boolean }>(), { modelValue: '', disabled: false });
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>();

const join = (arr: string[]) => arr.map((s) => s.trim()).filter(Boolean).join('，');
// 没颜色时也给一格，能直接填（不用先点「＋色组」）
const toGroups = (v: unknown) => { const g = splitColorGroups(v); return g.length ? g : ['']; };
const groups = ref<string[]>(toGroups(props.modelValue));

// 外面换了值（粘贴、导入、重新加载、拖动换行）才重拆；自己刚发出去的值与本地拼出来的一致，
// 不重拆——否则刚点出来的空色组、正在清空的那一格会被立刻吃掉
watch(() => props.modelValue, (v) => {
  if (String(v ?? '') !== join(groups.value)) groups.value = toGroups(v);
});

function setGroup(i: number, v: string) {
  groups.value[i] = v;
  emit('update:modelValue', join(groups.value));
}
function removeGroup(i: number) {
  groups.value.splice(i, 1);
  emit('update:modelValue', join(groups.value));
}
</script>

<style scoped>
.color-groups { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.cg-item { display: inline-flex; align-items: center; }
.cg-item .el-input { width: 92px; }
.cg-x { padding: 0 1px; color: var(--el-color-danger); }
.cg-add { white-space: nowrap; }
</style>
