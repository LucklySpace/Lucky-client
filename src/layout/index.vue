<template>
  <el-container>
    <TSide></TSide>

    <el-container class="main-container">
      <THeader></THeader>

      <TMain></TMain>

      <el-footer></el-footer>
    </el-container>
  </el-container>
</template>

<script lang="ts" setup>
  import THeader from "./header/index.vue";
  import TSide from "./side/index.vue";
  import TMain from "./main/index.vue";
</script>

<style lang="scss" scoped>
  .el-container {
    height: 100%;
    width: 100%;
    z-index: 1;
    min-width: 0;
    min-height: 0;
    overflow: hidden;

    .el-footer {
      height: 0px;
    }
  }

  .main-container {
    border: var(--main-border-color) solid 1px;
    box-sizing: border-box;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
</style>
