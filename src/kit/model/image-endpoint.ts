import { RequestInputError } from "../request-input-error.js";

/** The key is only sent to the exact configured origin. Never follow a provider redirect. */
export function imageEndpoint(base: string) {
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
    )
  )
    throw new RequestInputError("图片生成模型需要 HTTPS 或本机回环 HTTP 地址");
  url.pathname = url.pathname.replace(/\/+$/, "") + "/images/generations";
  return url;
}
