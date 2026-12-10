import { pathToFileURL } from 'node:url';
import { runSecurityChecks } from './security-suite.mjs';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runSecurityChecks();
  console.log(JSON.stringify(report, null, 2));
  if (report.results.some(({ result }) => result !== 'PASS')) process.exitCode = 1;
}
