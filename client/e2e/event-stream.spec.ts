import { test, expect } from "./fixtures";

test("the session event stream gets a new token when its token is rejected", async ({
  authenticatedPage: page,
}) => {
  const events = /\/api\/sessions\/[^/]+\/events\?/;
  const tokenOf = (url: string) => new URL(url).searchParams.get("urlToken");

  // Refuse the first token for good, as the server does once it has expired.
  let refused: string | null = null;
  await page.route(events, (route) => {
    const token = tokenOf(route.request().url());
    refused ??= token;
    return token === refused
      ? route.fulfill({ status: 401 })
      : route.continue();
  });

  const connected = page.waitForResponse(
    (response) => events.test(response.url()) && response.ok(),
  );
  await page.reload();
  const response = await connected;
  expect(refused).toBeTruthy();
  expect(tokenOf(response.url())).not.toBe(refused);
});
