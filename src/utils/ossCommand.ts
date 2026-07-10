/** OSS 上传路径追加 identifier 查询参数（与 FileController / MediaController @RequestParam 对齐） */
export function withOssIdentifier(path: string, identifier: string): string {
  const encoded = encodeURIComponent(identifier);
  return path.includes("?") ? `${path}&identifier=${encoded}` : `${path}?identifier=${encoded}`;
}
