/**
 * git ve docker compose'a verilen ortam. Panelin kendi değişkenleri geçirilmez: Compose dosyası `${DATA_DIR}` ya da
 * `environment: [ACME_EMAIL]` yazarak onları okuyabiliyor, aynı adlı değişken uygulamanın kendi değerini eziyordu.
 */
const PASS = [
  "PATH", "HOME", "USER", "LANG", "LC_ALL", "TZ", "TMPDIR", "SSL_CERT_FILE", "SSL_CERT_DIR", "DOCKER_CONFIG",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy",
];

export function childEnv(extra: NodeJS.ProcessEnv = {}, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(PASS.filter((k) => source[k] !== undefined).map((k) => [k, source[k]])), ...extra };
}
