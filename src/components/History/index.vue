<template>
  <el-dialog class="history-dialog" :closeOnClickModal="false" :modelValue="visible" :title="title" width="620px"
    @close="handleClose">
    <div class="history-dialog__content">
      <div class="search-container">
        <el-input v-model="searchStr" clearable @input="handleSearch" @keyup.enter="handleSearch">
          <template #prefix>
            <i class="iconfont icon-sousuo"></i>
          </template>
        </el-input>
      </div>

      <div v-loading="loading" class="history-container">
        <div v-if="data.length" class="history-list">
          <HistoryItem v-for="item in data" :key="item.messageId" :data="item" />
        </div>
        <el-empty v-else :image-size="96" description="暂无聊天历史" />
      </div>

      <div class="pagination-container">
        <Pagination :limit="pageInfo.pageSize" :page="pageInfo.currentPage" :total="pageInfo.total"
          @pagination="handlePage" />
      </div>
    </div>
  </el-dialog>
</template>

<script lang="ts" setup>
import { useMessageStore } from "@/store/modules/message";
import { reactive, ref, shallowRef, watch } from "vue";
import HistoryItem from "./item.vue";

const messageStore = useMessageStore();

const emit = defineEmits(["handleClose"]);

const props = defineProps({
  visible: {
    type: Boolean,
    required: true,
    default: false
  },
  title: {
    type: String,
    required: true,
    default: ""
  }
});

const data = shallowRef<any[]>([]);
const searchStr = ref("");
const loading = ref(false);

const pageInfo = reactive({
  currentPage: 1,
  pageSize: 10,
  total: 0
});

watch(
  () => props.visible,
  val => {
    if (val) {
      pageInfo.currentPage = 1;
      getList();
    } else {
      searchStr.value = "";
      data.value = [];
      pageInfo.total = 0;
    }
  }
);

const handlePage = (val: { page: number; limit: number }) => {
  pageInfo.currentPage = val.page;
  pageInfo.pageSize = val.limit;
  getList();
};

const handleSearch = () => {
  pageInfo.currentPage = 1;
  getList();
};

const getList = async () => {
  if (loading.value) return;

  loading.value = true;
  try {
    const res = await messageStore.handleHistoryMessage(
      { page: pageInfo.currentPage, size: pageInfo.pageSize },
      searchStr.value
    );
    data.value = res?.list ?? [];
    pageInfo.total = res?.total ?? 0;
  } finally {
    loading.value = false;
  }
};

const handleClose = () => {
  emit("handleClose");
};
</script>
<style lang="scss" scoped>
@use "@/assets/style/scss/index.scss" as *;

:global(.history-dialog.el-dialog) {
  max-width: calc(100vw - 80px);
  min-width: 560px;
  height: min(72vh, 600px);
  margin-top: 8vh;
  border-radius: 8px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

:global(.el-dialog__body) {
  padding: 0 !important;
}

:global(.history-dialog .el-dialog__header) {
  flex: 0 0 auto;
  padding: 12px 16px 8px;
  margin-right: 0;
  border-bottom: 1px solid #edf0f3;
}

:global(.history-dialog .el-dialog__title) {
  color: #202935;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.25;
}

:global(.history-dialog .el-dialog__headerbtn) {
  top: 11px;
  right: 12px;
  width: 28px;
  height: 28px;
}

:global(.history-dialog .el-dialog__body) {
  flex: 1;
  min-height: 0;
  padding: 0;
  overflow: hidden;
}

.history-dialog__content {
  height: 100%;
  min-height: 0;
  padding: 8px 14px 6px;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.search-container {
  flex: 0 0 auto;

  :deep(.el-input__wrapper) {
    height: 34px;
    padding: 0 10px;
    border-radius: 8px;
    box-shadow: 0 0 0 1px #d8dee8 inset;
  }

  :deep(.el-input__wrapper.is-focus) {
    box-shadow: 0 0 0 1px #409eff inset;
  }

  :deep(.el-input__inner) {
    font-size: 14px;
  }
}

.pagination-container {
  flex: 0 0 auto;
  display: flex;
  justify-content: center;
  min-height: 34px;
  padding-top: 5px;
  border-top: 1px solid #edf0f3;

  :deep(.el-pagination) {
    --el-pagination-button-width: 30px;
    --el-pagination-button-height: 30px;
    --el-pagination-button-font-size: 13px;
    align-items: center;
    gap: 6px;
    font-weight: 400;
  }

  :deep(.el-pagination .el-select) {
    width: 88px;
  }

  :deep(.el-pagination .el-select .el-select__wrapper),
  :deep(.el-pagination .el-input__wrapper) {
    min-height: 30px;
    height: 30px;
    border-radius: 8px;
    box-sizing: border-box;
  }

  :deep(.el-pagination button),
  :deep(.el-pagination .el-pager li) {
    width: 30px;
    min-width: 30px;
    height: 30px;
    line-height: 30px;
    border-radius: 6px;
    font-size: 13px;
    font-weight: 400;
  }

  :deep(.el-pagination__jump) {
    height: 30px;
    margin-left: 6px;
    font-size: 13px;
    font-weight: 400;
    color: #5f6975;
  }

  :deep(.el-pagination__editor.el-input) {
    width: 58px;
    height: 30px;
  }
}

.history-container {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 2px 4px 0;
  margin-top: 5px;
  @include scroll-bar();
}

.history-list {
  display: flex;
  flex-direction: column;
}
</style>
