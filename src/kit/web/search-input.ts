import { imageSize } from "image-size";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { isPrivateHost } from "./public-url.js";

const coordinate = Type.Optional(Type.Number({ minimum: 0, maximum: 1 }));
const region = Type.Object(
  { x_min: coordinate, y_min: coordinate, x_max: coordinate, y_max: coordinate },
  { additionalProperties: false, description: "Relative crop bounds. Defaults to the whole image." }
);
const imageInput = Type.Object(
  {
    url: Type.Optional(Type.String({ maxLength: 8192, description: "Public HTTP(S) image URL." })),
    attachment: Type.Optional(Type.String({ description: "An attached uploadId or Queen <file> path." })),
    base64: Type.Optional(
      Type.String({ description: "Standard Base64 without a data: prefix. Prefer attachment." })
    ),
    region: Type.Optional(region)
  },
  { additionalProperties: false, description: "For image_to_image only. Supply exactly one source." }
);

/** Pi and the local programs' MCP server expose the same parameters. */
export const SEARCH_PARAMETERS = Type.Object(
  {
    type: Type.Optional(Type.String({ enum: ["text", "text_to_image", "image_to_image"] })),
    query: Type.Optional(Type.String({ description: "Required except for image_to_image." })),
    image: Type.Optional(imageInput),
    numResults: Type.Optional(
      Type.Integer({ minimum: 1, maximum: 50, description: "Up to 20 web or 50 image results." })
    )
  },
  { additionalProperties: false }
);

export type ReadSearchAttachment = (id: string) => Promise<{
  file: { kind: string };
  bytes: Buffer;
}>;

export type ImageSearch =
  | { type: "text_to_image"; query: string }
  | {
      type: "image_to_image";
      query?: string;
      image: ({ url: string } | { base64: string }) & { region?: Static<typeof region> };
    };

const MAX_BYTES = 32 * 1024 * 1024;

/** DeepSeek signs its temporary links. Validate them without rewriting the string. */
export function publicImageUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^https?:\/\/[^/]/i.test(value) || /[\s\\\p{Cc}]/u.test(value)) return;
  const url = URL.parse(value);
  if (url?.hostname && !url.username && !url.password && !isPrivateHost(url.hostname)) return value;
}

export function checkDeepSeekQuery(query: string) {
  if (query.length > 20_000 || (query.length > 10_000 && [...query].length > 10_000))
    throw new Error("DeepSeek search query exceeds 10000 Unicode characters");
}

function checkedImage(bytes: Buffer) {
  if (bytes.length > MAX_BYTES) throw new Error("Search image exceeds 32 MiB");
  let size;
  try {
    size = imageSize(bytes);
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
    throw new Error("Invalid search image. Use JPEG, PNG, GIF or WebP.");
  }
  if (!["jpg", "png", "gif", "webp"].includes(size.type ?? ""))
    throw new Error("Search requires a JPEG, PNG, GIF or WebP image");
  if (![size.width, size.height].every((edge) => edge >= 10 && edge <= 8192))
    throw new Error("Search image width and height must each be 10–8192 pixels");
  return bytes.toString("base64");
}

async function imageSource(input: Static<typeof imageInput>, read?: ReadSearchAttachment) {
  const { url, attachment, base64 } = input;
  if ([url, attachment, base64].filter((v) => v !== undefined).length !== 1)
    throw new Error("Specify exactly one of image.url, image.attachment or image.base64");
  if (url !== undefined) {
    if (!publicImageUrl(url)) throw new Error("image.url must be a public HTTP(S) URL without credentials");
    return { url };
  }
  if (attachment !== undefined) {
    if (!read || !attachment.trim()) throw new Error("Search needs an available image attachment");
    const { file, bytes } = await read(attachment);
    if (file.kind !== "image") throw new Error("Search attachment must be an image");
    return { base64: checkedImage(bytes) };
  }
  if (!base64 || base64.length > Math.ceil(MAX_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64))
    throw new Error("image.base64 must be standard Base64 without a data: prefix, at most 32 MiB decoded");
  const encoded = checkedImage(Buffer.from(base64, "base64"));
  if (encoded !== base64) throw new Error("Invalid image.base64 encoding");
  return { base64: encoded };
}

export async function queryImage(value: unknown, read?: ReadSearchAttachment) {
  if (!Check(imageInput, value))
    throw new Error(
      "Invalid image input. Use a URL up to 8192 characters, an attachment or Base64 and optional region bounds in [0, 1]."
    );
  const bounds = value.region;
  if (bounds && !((bounds.x_max ?? 1) > (bounds.x_min ?? 0) && (bounds.y_max ?? 1) > (bounds.y_min ?? 0)))
    throw new Error("image.region requires x_max > x_min and y_max > y_min");
  const source = await imageSource(value, read);
  return bounds ? { ...source, region: bounds } : source;
}
