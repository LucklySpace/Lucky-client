import { logger } from "@/hooks/useLogger";
import JSEncrypt from "jsencrypt";
import Encrypt from "encryptlong";

export default class RSA {
  private publicKey: string = "";

  getPublicKey(): string {
    return this.publicKey;
  }

  setPublicKey(key: string): void {
    this.publicKey = key;
  }

  rsaPublicData(data: string): string | false {
    try {
      const jsencrypt = new JSEncrypt();
      jsencrypt.setPublicKey(this.publicKey);
      return jsencrypt.encrypt(data);
    } catch (error) {
      logger.error("auth", "RSA 公钥加密失败", error);
      return false;
    }
  }

  encrypt(data: string): string {
    try {
      const encryptor = new Encrypt();
      encryptor.setPublicKey(this.publicKey);
      return encryptor.encryptLong(data);
    } catch (error) {
      logger.error("auth", "RSA 长文本加密失败", error);
      throw error;
    }
  }
}
