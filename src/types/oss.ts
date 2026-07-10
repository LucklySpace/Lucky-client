/** 与 im-oss OssFileDto / FileVo 对齐 */

export interface OssFileInitPayload {
  uploadId?: string;
  bucketName?: string;
  identifier: string;
  fileName: string;
  fileType?: string;
  objectKey?: string;
  contentType?: string;
  fileSize?: number;
  partSize?: number;
  partNum: number;
}

export interface OssIdentifierQuery {
  identifier: string;
}

export interface OssDownloadQuery extends OssIdentifierQuery {
  range?: string;
}

export interface FileVo {
  identifier?: string;
  url?: string;
  objectKey?: string;
  [key: string]: unknown;
}
