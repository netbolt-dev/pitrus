// The region of a storage, when the person leaves it empty: most providers put it in the address of the service, and
// the others take any (docs/adr/0057). The server tries the storage before it saves anything: a wrong guess is refused
// with the field to fill.

/** The addresses that hold their region, by provider. */
const REGIONS: readonly RegExp[] = [
  /^s3[.-]([a-z0-9-]+)\.(?:scw\.cloud|amazonaws\.com|wasabisys\.com|backblazeb2\.com|io\.cloud\.ovh\.(?:net|us))$/u,
  /^([a-z0-9-]+)\.(?:digitaloceanspaces\.com|your-objectstorage\.com|linodeobjects\.com)$/u,
];

/** The region of an address of storage; the usual one of a self-hosted service when the address holds none. */
export function regionOf(endpoint: string): string {
  let host: string;
  try {
    host = new URL(endpoint.trim()).hostname;
  } catch {
    return "us-east-1";
  }
  if (host.endsWith(".r2.cloudflarestorage.com")) return "auto";
  for (const pattern of REGIONS) {
    const region = pattern.exec(host)?.[1];
    if (region !== undefined) return region;
  }
  return "us-east-1";
}
