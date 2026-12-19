use serde_json::{json, Value};
use std::env;

#[tauri::command]
pub fn configured() -> bool {
    ["CREATOR_ENDPOINT", "CREATOR_MODEL"].iter().all(|name| env::var(name).is_ok_and(|s| !s.trim().is_empty()))
}

#[tauri::command]
pub async fn design(mut request: Value) -> Result<Value, String> {
    let url = env::var("CREATOR_ENDPOINT").map_err(|_| "未设置模型地址")?;
    let model = env::var("CREATOR_MODEL").map_err(|_| "未设置模型")?;
    let instruction = if request["mode"] == "editPart" {
        "Edit only the selected part. Return a JSON object with only changed fields: color (hex #RRGGBB), holes (integer from allowedHoles, straight beams only). Keep its center and direction. Return {} for unsupported requests. Never output a full model."
    } else {
        include_str!("../design.txt")
    };
    let image = request.as_object_mut().and_then(|obj| obj.remove("image"));
    let mut content = vec![json!({"type":"text","text":request.to_string()})];
    if let Some(Value::String(data)) = image {
        if !data.starts_with("data:image/jpeg;base64,") || data.len() > 3000000 {return Err("图片格式或大小不符合要求".into())}
        content.push(json!({"type":"image_url","image_url":{"url":data}}));
    }
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(60)).build().map_err(|_|"网络初始化失败")?;
    let mut query = client.post(url).json(&json!({"model":model,"messages":[
        {"role":"system","content":instruction},
        {"role":"user","content":content}
    ],"response_format":{"type":"json_object"}}));
    if let Ok(key) = env::var("CREATOR_KEY") {query=query.bearer_auth(key)}
    let response=query.send().await.map_err(|_|"模型服务连接失败")?;
    if !response.status().is_success(){return Err(format!("模型请求失败 {}",response.status()))}
    let reply:Value=response.json().await.map_err(|_|"模型响应格式错误")?;
    serde_json::from_str(reply["choices"][0]["message"]["content"].as_str().unwrap_or("")).map_err(|_|"模型未返回搭建方案".into())
}
