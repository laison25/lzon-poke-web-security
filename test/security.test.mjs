import assert from 'node:assert/strict';
import test from 'node:test';
import { runSecurityChecks } from '../security-suite.mjs';
import { runtimeConfig } from '../server.mjs';

test('mười bài kiểm chứng bảo mật tạo bằng chứng từ các kiểm tra thực', async (t) => {
  const { results } = await runSecurityChecks();
  assert.equal(results.length, 10);
  for (const result of results) await t.test(result.name, () => assert.equal(result.result, 'PASS', result.response));
});

test('cấu hình triển khai yêu cầu origin HTTPS và lưu trữ ngoài máy chủ', () => {
  assert.throws(() => runtimeConfig({ RENDER: 'true', RENDER_EXTERNAL_URL: 'https://shop.example.test' }), /DATABASE_URL/);
  assert.throws(() => runtimeConfig({ NODE_ENV: 'production', APP_ORIGIN: 'http://shop.example.test', DATABASE_URL: 'configured' }), /HTTPS/);
  assert.deepEqual(runtimeConfig({ RENDER: 'true', RENDER_EXTERNAL_URL: 'https://shop.example.test', PORT: '10000', DATABASE_URL: 'configured' }),
    { port: 10000, origin: 'https://shop.example.test' });
});
