export function assetUrl(path: string): string {
  return `${import.meta.env.BASE_URL}${path.replace(/^\/+/, "")}`;
}

export function isPrivatePreview(): boolean {
  return import.meta.env.DEV && new URLSearchParams(window.location.search).get("preview") === "1";
}
