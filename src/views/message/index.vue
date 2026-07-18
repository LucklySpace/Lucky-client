<template>
  <el-container>
    <!-- 会话列表 -->
    <el-aside width="240px" class="chat-aside">
      <!-- 「已登录 N 台其他设备」横幅：常驻列表上方，不随虚拟列表滚动 -->
      <!-- <DeviceBanner /> -->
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
  import DeviceBanner from "@/components/Device/Banner.vue";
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

  // 横幅固定在上、会话列表撑满剩余高度并在内部滚动
  .chat-aside {
    display: flex;
    flex-direction: column;
  }

  .chat-aside .control_message {
    flex: 1;
    min-height: 0;
  }

  .control_message {
    height: 100%;
    min-height: 0;
  }
</style>
