import type { SearchServiceId } from "./search-services.js";
import type { ImageSearch } from "./search-input.js";

/** Keep the source page separate from the image and its temporary links. */
export interface SearchImage {
  url?: string;
  thumbnailUrl?: string;
  originalUrl?: string;
  alt?: string;
}

/** Provider-neutral sources returned by search. */
export interface WebSource {
  title?: string;
  url: string;
  snippet?: string;
  text?: string;
  date?: string;
  image?: SearchImage;
}

/** A page as a reader returns it: text the model can read, never raw HTML. */
export interface WebPage {
  url: string;
  title?: string;
  content: string;
  status: number;
  contentType: string;
  truncated: boolean;
  bytes: number;
}

export interface SearchProvider {
  id: SearchServiceId;
  search(query: string, numResults: number, signal: AbortSignal): Promise<{ sources: WebSource[] }>;
  searchImages?(
    input: ImageSearch,
    numResults: number,
    signal: AbortSignal
  ): Promise<{ sources: WebSource[] }>;
  fetch(url: string, signal: AbortSignal): Promise<WebPage>;
}
