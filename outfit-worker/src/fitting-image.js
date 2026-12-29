import { Buffer } from "node:buffer";
import { CONFIG } from "./http.js";
import { cosSignedUrl } from "./photos.js";

// 只向此固定地址发凭证。客户端不能指定模型、指令、文件地址或转发目标。
const endpoint = "https://relay.tuqingyu.xyz/v1/images/edits";
const prompt = `Edit image 1 in place for a realistic virtual fitting. Return one unretouched photograph with the same framing and aspect ratio as image 1. Only change the clothes.
Image 1 is the sole source for the person and scene. Preserve the exact face, hair, expression, skin tone, body build, proportions, hand positions, posture, camera distance, lighting, reflections and background. Keep any phone and its grip in front of the face or clothes. No slimming, stretching or beauty retouching. Preserve the original crop, even for a partial body. Never add missing legs or feet.
Image 2 supplies clothing only. Identify the main outfit worn by the prominent person. Ignore any screenshot controls, magazine layout, captions, props and other people. Transfer the complete visible outfit together, including every visible clothing layer, top and bottoms or dress, and shoes only if visible in both photos. Remove the corresponding original garments completely. Preserve garment cut, fit, color, print placement, texture, hems, pockets and layering. Keep unrelated garments when the reference does not show their replacement.
Fit the fabric naturally to the actual body and pose in image 1, with correct folds, shadows, realistic exposed arms and natural hand occlusions. Infer only missing fabric. Never transfer the second person's face, build, pose, surroundings, props or captions. No added text or collage.`;

// 仅允许本地定义的提示进入响应和共享记录。
export class FittingError extends Error {}

async function inputPhoto(env, key) {
  const url = await cosSignedUrl(env, key);
  // workerd 只接受 manual 或 follow。manual 让 3xx 进入下方失败分支。
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
  const max = CONFIG.image.max_upload_bytes;
  if (!response.ok || Number(response.headers.get("content-length")) > max) {
    await response.body?.cancel();
    throw new FittingError("无法读取照片，请刷新后重新选择");
  }
  const image = new Uint8Array(await response.arrayBuffer());
  const isJpeg = image[0] === 255 && image[1] === 216 && image[2] === 255;
  if (image.length > max || (!isJpeg && !isPng(image))) {
    throw new FittingError("照片无法读取，请重新选择清晰的原图");
  }
  return new Blob([image], { type: isJpeg ? "image/jpeg" : "image/png" });
}

function isPng(bytes) {
  const header = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
  return bytes.length >= 33 && header.every((byte, i) => bytes[i] === byte);
}

export async function generateFitting(env, personKey, ideaKey) {
  let photos;
  try {
    photos = await Promise.all([inputPhoto(env, personKey), inputPhoto(env, ideaKey)]);
  } catch (error) {
    if (error instanceof FittingError) throw error;
    throw new FittingError("读取试穿原图失败，请刷新后再试");
  }
  const form = new FormData();
  form.set("model", "gpt-image-2");
  form.set("prompt", prompt);
  form.set("n", "1");
  form.set("quality", "medium");
  form.set("size", "auto");
  form.set("output_format", "png");
  photos.forEach((photo, i) => {
    const name = i === 0 ? "person" : "outfit";
    form.append("image[]", photo, name + (photo.type === "image/jpeg" ? ".jpg" : ".png"));
  });

  // 禁止重定向和自动重试。不要将提供方响应、错误文本或请求头写入日志。
  const res = await fetch(endpoint, {
    method: "POST", headers: { Authorization: "Bearer " + env.TRYON_IMAGE_KEY },
    body: form, redirect: "manual", signal: AbortSignal.timeout(100000),
  });
  if (!res.ok || Number(res.headers.get("content-length")) > 24 * 1024 * 1024) {
    await res.body?.cancel();
    if (res.ok) throw new FittingError("试穿图片超出大小限制");
    if (res.status === 429) throw new FittingError("试穿服务繁忙，请稍后再试");
    if (res.status === 400 || res.status === 422) throw new FittingError("未能生成试穿图，请换一组清晰的穿搭照片");
    if (res.status === 401 || res.status === 403) throw new FittingError("生图服务授权失败，请联系管理员");
    throw new FittingError("生图服务未能返回结果（" + res.status + "），请稍后再试");
  }
  const encoded = (await res.json()).data?.[0]?.b64_json;
  if (typeof encoded !== "string" || encoded.length > 22 * 1024 * 1024) {
    throw new FittingError("未收到有效的试穿图片");
  }
  const buf = Buffer.from(encoded, "base64");
  if (!isPng(buf) || !buf.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex"))) {
    throw new FittingError("试穿图片不完整，请稍后再试");
  }
  return { buf, contentType: "image/png", ext: "png" };
}
