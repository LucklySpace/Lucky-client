<template>
  <el-container>
    <!-- 会话列表 -->
    <el-aside width="240px">
      <ChatView class="control_message">
      </ChatView>
    </el-aside>

    <!-- 消息内容 -->
    <el-main>
      <ContentView class="control_message">
      </ContentView>
    </el-main>

  </el-container>
</template>

<script lang="ts" setup>
  import ContentView from "./ContentView/index.vue";
  import ChatView from "./ChatView/index.vue";
</script>


<style lang="scss" scoped>
  .el-container {
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .el-aside,
  .el-main {
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .control_message {
    height: 100%;
    min-height: 0;
  }
</style>
