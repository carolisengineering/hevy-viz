// Attribute reading for export.xml's one-line start tags.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export const decode = (text: string) =>
  text.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));/g, (whole, hex?: string, dec?: string, name?: string) => {
    if (hex || dec) return String.fromCodePoint(hex ? parseInt(hex, 16) : parseInt(dec!, 10));
    return ENTITIES[name!] ?? whole;
  });

export function attributes(line: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const [, name, value] of line.matchAll(/(\w+)="([^"]*)"/g)) attrs[name!] = decode(value!);
  return attrs;
}

export const DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4}$/;
