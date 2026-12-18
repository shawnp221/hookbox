import { test, expect } from '@playwright/test';

test('a captured request appears live', async ({ page, request }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Create endpoint' }).click();
    await page.waitForURL('**/e/**');
    const url = (await page.locator('code').first().textContent())!;
    await request.post(`${url}/demo`, { data: { hello: 'world' } });
    await expect(page.getByRole('button', { name: /POST \/demo/ })).toBeVisible();
});