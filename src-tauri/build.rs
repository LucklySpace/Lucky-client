fn main() {
    // netcore：从仓库根 proto/ 生成 IMConnectMessage 的 prost 绑定。
    // 使用 protox（纯 Rust 解析）避免依赖系统 protoc；well-known 类型（google.protobuf.Any）
    // 由 protox 内置解析、并由 prost-build 默认映射到 ::prost_types，不会重复生成。
    // 若移除 netcore 模块，删除本段与相关构建依赖即可，tauri_build::build() 保持不变。
    let fds = protox::compile(["../proto/im_connect.proto"], ["../proto"])
        .expect("netcore: protox 编译 im_connect.proto 失败");
    prost_build::Config::new()
        .compile_fds(fds)
        .expect("netcore: prost 生成绑定失败");
    println!("cargo:rerun-if-changed=../proto/im_connect.proto");

    tauri_build::build()
}
