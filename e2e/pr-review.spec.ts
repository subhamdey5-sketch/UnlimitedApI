import { expect, test, type Page } from '@playwright/test';

async function signupAndLogin(page: Page, email: string, password: string) {
  await page.goto('/signup');
  await page.getByLabel(/email address/i).fill(email);
  await page.getByLabel(/^password$/i).fill(password);
  await page.getByRole('checkbox', { name: /i agree to the terms/i }).check();
  await page.getByRole('checkbox', { name: /i have read the privacy policy/i }).check();
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('status')).toContainText(/if this email is eligible/i);

  await page.goto('/login');
  await page.getByLabel(/email address/i).fill(email);
  await page.getByLabel(/^password$/i).fill(password);
  await page.getByRole('button', { name: /^log in$/i }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test.describe('PR Review Copilot E2E', () => {
  test('1. signup with explicit Terms and Privacy consent', async ({ page }) => {
    await page.goto('/signup');

    const submitBtn = page.getByRole('button', { name: /create account/i });
    await expect(submitBtn).toBeDisabled();

    await page.getByLabel(/email address/i).fill('e2e-signup@example.com');
    await page.getByLabel(/^password$/i).fill('E2ESignupStrongPass!2026');
    await expect(submitBtn).toBeDisabled();

    await page.getByRole('checkbox', { name: /i agree to the terms/i }).check();
    await expect(submitBtn).toBeDisabled();

    await page.getByRole('checkbox', { name: /i have read the privacy policy/i }).check();
    await expect(submitBtn).toBeEnabled();

    await submitBtn.click();
    await expect(page.getByRole('status')).toContainText(/check your email/i);
  });

  test('2. run a review with stubbed model and watch live agent trace', async ({ page }) => {
    await signupAndLogin(page, 'e2e-trace@example.com', 'E2ETraceStrongPass!2026');

    await page
      .getByLabel(/paste a github pr url/i)
      .fill('https://github.com/octocat/hello-world/pull/42');
    await page.getByRole('button', { name: /start review/i }).click();

    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
    await expect(page.getByText('Fetch PR diff')).toBeVisible();
    await expect(
      page.getByText(/review complete: 1 verified high-severity finding/i),
    ).toBeVisible();
    await expect(page.getByText('waiting for you')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Unverified JWT decoded without signature check' }),
    ).toBeVisible();
    await expect(page.getByText('src/auth.ts', { exact: true })).toBeVisible();
  });

  test('3. approve verified finding and post to mocked GitHub after confirmation', async ({
    page,
    request,
  }) => {
    await signupAndLogin(page, 'e2e-post@example.com', 'E2EPostStrongPass!2026');

    // Save GitHub PAT in Settings
    await page.goto('/settings');
    await page.getByLabel(/github pat/i).fill('ghp_E2EMockGitHubToken123456');
    await page.getByRole('button', { name: /save encrypted token/i }).click();
    await expect(page.getByRole('status')).toContainText(/encrypted and saved/i);

    // Start PR review
    await page.goto('/dashboard');
    await page
      .getByLabel(/paste a github pr url/i)
      .fill('https://github.com/octocat/hello-world/pull/42');
    await page.getByRole('button', { name: /start review/i }).click();

    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
    await expect(
      page.getByRole('heading', { name: 'Unverified JWT decoded without signature check' }),
    ).toBeVisible();

    // Approve finding
    await page.getByRole('button', { name: /^approve$/i }).click();
    const postBtn = page.getByRole('button', { name: /post approved comments to github/i });
    await expect(postBtn).toBeEnabled();

    // Open confirmation modal and confirm
    await postBtn.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('https://github.com/octocat/hello-world/pull/42');
    await expect(dialog).toContainText('Unverified JWT decoded without signature check');

    await dialog.getByRole('button', { name: /^confirm$/i }).click();
    await expect(page.getByRole('status')).toContainText(/posted 1 review comment\(s\) to github/i);

    // Confirm mocked GitHub backend actually received the comment
    const postedRes = await request.get('http://localhost:4000/__e2e/posted');
    const postedJson = (await postedRes.json()) as {
      posted: Array<{ prUrl: string; comments: Array<{ path: string; line: number }> }>;
    };
    expect(postedJson.posted.length).toBeGreaterThanOrEqual(1);
    const lastPost = postedJson.posted[postedJson.posted.length - 1];
    expect(lastPost?.prUrl).toBe('https://github.com/octocat/hello-world/pull/42');
    expect(lastPost?.comments[0]?.path).toBe('src/auth.ts');
  });
});
