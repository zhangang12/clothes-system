<template>
  <div class="invoice-image" @dragover.prevent @drop.prevent="drop">
    <div class="controls">
      <el-button size="small" :loading="busy" @click="picker?.click()">{{
        url ? '更换发票图片' : '选择发票图片'
      }}</el-button>
      <span>可拖入图片，上传后自动识别票号</span>
      <el-button v-if="url" link @click="clear">移除原件</el-button>
    </div>
    <input ref="picker" hidden type="file" accept="image/png,image/jpeg,image/webp,application/pdf" @change="pick" />
    <div v-if="preview && imageFile" class="paper">
      <img :src="preview" alt="发票原件" /><i v-if="box" :style="boxStyle" />
    </div>
    <a v-else-if="preview" :href="preview" target="_blank" rel="noopener">查看发票原件</a>
    <p v-if="message" role="status">{{ message }}</p>
    <div v-if="choices.length" class="controls">
      核对后采用
      <el-button v-for="item in choices" :key="item.number" size="small" @click="use(item)">{{
        item.number
      }}</el-button>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { http, errToast } from '@/api';
import { signedUrl } from '@/utils/secureFile';
import { UPLOAD_MAX_BYTES } from '@i9/types';
interface Candidate {
  number: string;
  score: number;
  box: number[];
}
const props = defineProps<{ url: string; number: string }>();
const emit = defineEmits<{
  (e: 'update:url', v: string): void;
  (e: 'update:number', v: string): void;
  (e: 'busy', v: boolean): void;
}>();
const picker = ref<HTMLInputElement>(),
  preview = ref(''),
  busy = ref(false),
  message = ref(''),
  choices = ref<Candidate[]>([]),
  box = ref<number[]>();
const imageFile = computed(() => /\.(png|jpe?g|webp)($|&)/i.test(decodeURIComponent(props.url || '')));
const boxStyle = computed(() => {
  const [x, y, w, h] = box.value || [];
  return { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' };
});
let generation = 0,
  previewGeneration = 0,
  lastAuto: string | undefined;
watch(
  () => props.url,
  async (url) => {
    const ticket = ++previewGeneration;
    preview.value = '';
    if (url) {
      try {
        const src = await signedUrl(url);
        if (ticket === previewGeneration) preview.value = src;
      } catch {
        if (ticket === previewGeneration) message.value = '原件预览加载失败，可重新打开草稿';
      }
    }
  },
  { immediate: true }
);
onBeforeUnmount(() => {
  generation++;
  previewGeneration++;
  emit('busy', false);
});
function clear() {
  generation++;
  busy.value = false;
  emit('busy', false);
  emit('update:url', '');
  if (lastAuto !== undefined && props.number === lastAuto) emit('update:number', '');
  lastAuto = undefined;
  choices.value = [];
  box.value = undefined;
  message.value = '';
}
function use(c: Candidate) {
  emit('update:number', c.number);
  lastAuto = c.number;
  box.value = c.box;
  choices.value = [];
  message.value = '已按票面带入发票号码，请核对后保存。';
}
function pick(e: Event) {
  const el = e.target as HTMLInputElement;
  if (el.files?.[0]) upload(el.files[0]);
  el.value = '';
}
function drop(e: DragEvent) {
  const files = e.dataTransfer?.files;
  if (files?.length === 1) upload(files[0]);
  else message.value = '请每次选择一份发票原件。';
}
async function upload(file: File) {
  if (file.size > UPLOAD_MAX_BYTES || !/\.(png|jpe?g|webp|pdf)$/i.test(file.name)) {
    message.value = '请选择符合上传限制的发票图片或 PDF。';
    return;
  }
  const ticket = ++generation;
  const priorAuto = lastAuto;
  const initial = props.number;
  busy.value = true;
  emit('busy', true);
  box.value = undefined;
  choices.value = [];
  message.value = '正在上传原件并读取票号…';
  try {
    const form = new FormData();
    form.append('sensitive', '1');
    form.append('file', file);
    const { data } = await http.post<unknown, any>('/uploads/invoice-image?sensitive=1', form, { timeout: 90000 });
    if (ticket !== generation) return;
    emit('update:url', data.url);
    const protectedValue = !!props.number && (props.number !== initial || props.number !== priorAuto);
    if (!protectedValue && props.number === priorAuto) emit('update:number', '');
    lastAuto = undefined;
    const found: Candidate[] = data.candidates || [];
    if (data.automatic && found.length === 1 && (!protectedValue || props.number === found[0].number)) {
      use(found[0]);
      return;
    }
    choices.value = found;
    message.value =
      data.message ||
      (found.length
        ? protectedValue
          ? '已保留手填号码，请对照原件选择。'
          : '请对照票面选择号码。'
        : '未读到清晰的发票号码，请手填或更换图片。');
  } catch (e: any) {
    if (ticket === generation) {
      message.value = '上传未完成，请重新选择文件。';
      errToast(e?.response?.data?.msg || message.value);
    }
  } finally {
    if (ticket === generation) {
      busy.value = false;
      emit('busy', false);
    }
  }
}
</script>
<style scoped>
.invoice-image {
  width: 100%;
  padding: 10px;
  border: 1px dashed #97aabc;
  border-radius: 5px;
}
.controls {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.controls span,
p {
  color: #56636b;
  font-size: 12px;
}
p {
  margin: 3px 0;
}
.paper {
  position: relative;
  display: table;
  max-width: 100%;
  margin-top: 6px;
}
.paper img {
  display: block;
  max-width: 100%;
  max-height: 205px;
}
.paper i {
  position: absolute;
  border: 2px solid #b46612;
  background: #ffbd4d28;
  pointer-events: none;
}
</style>
