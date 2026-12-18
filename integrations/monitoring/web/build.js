import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bridgeKey, writeKey } from '../../../src/monitoring/protocol.js';
import sites from './sites.json' with { type: 'json' };

export async function bundle(site, key) {
  const { host, appId, aliases = [], sameOrigin = false } = site;
  const config = { hosts: [host, ...aliases], appId, writeKey: writeKey(key, appId), sameOrigin };
  const read = path => readFile(new URL(path, import.meta.url), 'utf8');
  return [
    await read('../../../src/monitoring/sdk.js'),
    await read('./visits.js'),
    'installVisits(' + JSON.stringify(config) + ');',
  ].join('\n');
}

if (import.meta.main) {
  const key = bridgeKey(process.env);
  const output = process.argv[2];
  await mkdir(output, { recursive: true });
  for (const site of sites) {
    await writeFile(join(output, site.host + '.js'), await bundle(site, key), { flag: 'wx' });
  }
}
