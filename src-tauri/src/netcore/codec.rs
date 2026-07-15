//! netcore 编解码：与前端 `Websocket.worker.ts` 的 `Codec` 字节对齐。
//!
//! 出站：把逻辑消息编码成 `IMConnectMessage`（proto 模式）或直接 JSON 文本（json 模式）。
//! 入站：把 `IMConnectMessage` 解码成可结构化克隆的纯 JSON，字段命名对齐前端产物
//! （requestId / clientIp 等 camelCase），供 `netcore://message` 事件上抛。

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use prost::Message;
use prost_types::{value::Kind, Any, ListValue, Struct, Value as PbValue};
use serde_json::{json, Map, Value as Json};

/// prost 由 build.rs 生成的 `im` 包绑定（IMConnectMessage → ImConnectMessage）。
pub mod pb {
    include!(concat!(env!("OUT_DIR"), "/im.rs"));
}
pub use pb::ImConnectMessage;

/// 与前端 `Codec.jsonToAny` 一致的 type_url。
const JSON_TYPE_URL: &str = "type.googleapis.com/json";

/// 把任意 JSON 包装成 `google.protobuf.Any`，与前端 `Codec.jsonToAny` 字节对齐：
/// `type_url = ".../json"`，`value = JSON.stringify(data)` 的 UTF-8 字节。
fn json_to_any(data: &Json) -> Any {
    Any {
        type_url: JSON_TYPE_URL.to_string(),
        value: serde_json::to_vec(data).unwrap_or_default(),
    }
}

/// 编码一条出站 IMConnectMessage（注册 / 心跳 / 业务消息）。
/// 仅填充前端会用到的字段；其余为 proto3 默认值（编码时省略）。
pub fn encode_envelope(
    code: i32,
    token: &str,
    data: &Json,
    device_type: Option<&str>,
    timestamp_ms: i64,
) -> Vec<u8> {
    let msg = ImConnectMessage {
        code,
        token: token.to_string(),
        data: Some(json_to_any(data)),
        device_type: device_type.unwrap_or_default().to_string(),
        timestamp: timestamp_ms,
        ..Default::default()
    };
    msg.encode_to_vec()
}

/// 从逻辑消息（`{code, token, data, deviceType}`）编码出站 protobuf 帧。
pub fn encode_from_json(msg: &Json, timestamp_ms: i64) -> Vec<u8> {
    let code = msg.get("code").and_then(Json::as_i64).unwrap_or(0) as i32;
    let token = msg.get("token").and_then(Json::as_str).unwrap_or("");
    let device_type = msg.get("deviceType").and_then(Json::as_str);
    let data = msg.get("data").cloned().unwrap_or(Json::Null);
    encode_envelope(code, token, &data, device_type, timestamp_ms)
}

/// 解码一条入站二进制帧为纯 JSON。字段命名与前端 `Codec.decode` 产物对齐。
pub fn decode_binary(bytes: &[u8]) -> Json {
    match ImConnectMessage::decode(bytes) {
        Ok(m) => {
            let data = m.data.as_ref().map(any_to_json).unwrap_or(Json::Null);
            json!({
                "code": m.code,
                "token": m.token,
                "message": m.message,
                "requestId": m.request_id,
                "timestamp": m.timestamp,
                "clientIp": m.client_ip,
                "userAgent": m.user_agent,
                "deviceName": m.device_name,
                "deviceType": m.device_type,
                "metadata": m.metadata,
                "data": data,
            })
        }
        // 非 protobuf：尝试 UTF-8 JSON，最后回退 base64（绝不丢帧）
        Err(_) => decode_text(bytes),
    }
}

/// 解码一条入站文本帧（json 协议模式）为 JSON；非 JSON 时原样成字符串。
pub fn decode_text(bytes: &[u8]) -> Json {
    match std::str::from_utf8(bytes) {
        Ok(s) => serde_json::from_str::<Json>(s).unwrap_or_else(|_| Json::String(s.to_string())),
        Err(_) => json!({ "raw_b64": B64.encode(bytes) }),
    }
}

/// `google.protobuf.Any` → JSON，覆盖前端 `Codec.anyToJs` 的分支：
/// json / Struct / ListValue / Value / 文本 JSON / base64 回退。
fn any_to_json(a: &Any) -> Json {
    let url = a.type_url.as_str();
    let raw = a.value.as_slice();

    if url.contains("json") {
        if let Ok(v) = serde_json::from_slice::<Json>(raw) {
            return v;
        }
    } else if url.contains("Struct") {
        if let Ok(s) = Struct::decode(raw) {
            return struct_to_json(&s);
        }
    } else if url.contains("ListValue") {
        // 注意：必须在 "Value" 之前判定，"ListValue".contains("Value") 亦为真
        if let Ok(l) = ListValue::decode(raw) {
            return list_to_json(&l);
        }
    } else if url.contains("Value") {
        if let Ok(v) = PbValue::decode(raw) {
            return value_to_json(&v);
        }
    }

    // 回退：能当 JSON 文本就解析，否则 base64
    if let Ok(s) = std::str::from_utf8(raw) {
        let t = s.trim_start();
        if t.starts_with('{') || t.starts_with('[') || t.starts_with('"') {
            if let Ok(v) = serde_json::from_str::<Json>(s) {
                return v;
            }
        }
    }
    Json::String(B64.encode(raw))
}

fn struct_to_json(s: &Struct) -> Json {
    let mut m = Map::new();
    for (k, v) in &s.fields {
        m.insert(k.clone(), value_to_json(v));
    }
    Json::Object(m)
}

fn list_to_json(l: &ListValue) -> Json {
    Json::Array(l.values.iter().map(value_to_json).collect())
}

fn value_to_json(v: &PbValue) -> Json {
    match &v.kind {
        Some(Kind::NullValue(_)) | None => Json::Null,
        Some(Kind::NumberValue(n)) => json!(n),
        Some(Kind::StringValue(s)) => Json::String(s.clone()),
        Some(Kind::BoolValue(b)) => Json::Bool(*b),
        Some(Kind::StructValue(s)) => struct_to_json(s),
        Some(Kind::ListValue(l)) => list_to_json(l),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_json_any() {
        // 注册报文：data 为字符串，与前端 jsonToAny 一致（JSON.stringify("registrar") = "\"registrar\""）
        let bytes = encode_envelope(200, "tok", &json!("registrar"), Some("desktop"), 123);
        let decoded = decode_binary(&bytes);
        assert_eq!(decoded["code"], 200);
        assert_eq!(decoded["token"], "tok");
        assert_eq!(decoded["deviceType"], "desktop");
        assert_eq!(decoded["timestamp"], 123);
        assert_eq!(decoded["data"], json!("registrar"));
    }

    #[test]
    fn object_data_round_trips() {
        let payload = json!({"a": 1, "b": ["x", true, null]});
        let bytes = encode_envelope(1, "t", &payload, None, 0);
        let decoded = decode_binary(&bytes);
        assert_eq!(decoded["data"], payload);
    }

    #[test]
    fn struct_any_decodes() {
        // 服务端可能以 google.protobuf.Struct 承载结构化数据
        let mut fields = std::collections::BTreeMap::new();
        fields.insert(
            "name".to_string(),
            PbValue { kind: Some(Kind::StringValue("lucky".into())) },
        );
        fields.insert(
            "n".to_string(),
            PbValue { kind: Some(Kind::NumberValue(3.0)) },
        );
        let s = Struct { fields: fields.into_iter().collect() };
        let any = Any {
            type_url: "type.googleapis.com/google.protobuf.Struct".into(),
            value: s.encode_to_vec(),
        };
        assert_eq!(any_to_json(&any), json!({"name": "lucky", "n": 3.0}));
    }
}
