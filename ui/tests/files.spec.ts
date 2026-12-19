import { test, expect } from '@playwright/test';

const mockStationConfig = {
  status: 'running',
  version: '0.1.0',
  callsign: 'F4JXQ',
  node_id: 'dtn://f4jxq/',
  admin_endpoints: ['dtn://f4jxq/~admin'],
  storage: { in_memory: false, sqlite_path: '/tmp/bundles.db' },
  grpc: { enabled: true, address: '127.0.0.1:50051' },
  web: { address: '0.0.0.0:8080', static_dir: './web/dist' },
  clas: [],
  routes: [],
};

const mockFilesList = [
  {
    id: '[dtn://f4abc/, 1000, 0]',
    source_eid: 'dtn://f4abc/files',
    destination_eid: 'dtn://f4jxq/files',
    creation_timestamp: 1000,
    lifetime_secs: 3600,
    expiry_timestamp: 1730764800,
    size: 256,
    payload_path: '/tmp/files/bundle_1000.bin',
    mime_type: 'text/markdown',
    is_sticky: false,
    is_read: false,
    created_at: '2026-11-04T12:00:00Z',
  },
  {
    id: '[dtn://f4def/, 2000, 0]',
    source_eid: 'dtn://f4def/files',
    destination_eid: 'dtn://f4jxq/files',
    creation_timestamp: 2000,
    lifetime_secs: 86400,
    expiry_timestamp: 1730851200,
    size: 1024,
    payload_path: '/tmp/files/bundle_2000.bin',
    mime_type: 'image/png',
    is_sticky: true,
    is_read: true,
    created_at: '2026-11-04T12:30:00Z',
  },
];

const mockDetailMarkdown = {
  bundle: {
    id: '[dtn://f4abc/, 1000, 0]',
    source_eid: 'dtn://f4abc/files',
    destination_eid: 'dtn://f4jxq/files',
    creation_timestamp: 1000,
    lifetime_secs: 3600,
    expiry_timestamp: 1730764800,
    size: 256,
    payload_path: '/tmp/files/bundle_1000.bin',
    mime_type: 'text/markdown',
    is_sticky: false,
    is_read: true,
    created_at: '2026-11-04T12:00:00Z',
  },
  payload_preview:
    '# Hamradio Weather Report 📡🛰️\n\nQTH Paris sunny 21°C.\n\n![Antenna](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==)\n\n73 de F4ABC',
  file_missing: false,
};

const mockDetailMissingFile = {
  bundle: {
    id: '[dtn://f4missing/, 3000, 0]',
    source_eid: 'dtn://f4missing/files',
    destination_eid: 'dtn://f4jxq/files',
    creation_timestamp: 3000,
    lifetime_secs: 3600,
    expiry_timestamp: 1730764800,
    size: 500,
    payload_path: '/tmp/files/ghost.bin',
    mime_type: 'application/octet-stream',
    is_sticky: false,
    is_read: true,
    created_at: '2026-11-04T13:00:00Z',
  },
  payload_preview: null,
  file_missing: true,
};

test.describe('Files Internal DTN Service (BUNDLE_LIST & Detail)', () => {
  test.beforeEach(async ({ page }) => {
    // Config route
    await page.route('**/api/v1/config', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mockStationConfig),
      });
    });

    // Services route
    await page.route('**/api/v1/services', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            eid: 'dtn://f4jxq/files',
            type: 'Built-in Files',
            registered_at: '2026-11-04T14:00:00+01:00',
          },
        ]),
      });
    });

    // Mock SSE events
    await page.route('**/api/v1/events', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'event: connected\ndata: {}\n\n',
      });
    });

    // Files routes
    await page.route(/\/api\/files\/v1(\/.*)?$/, async (route) => {
      const url = route.request().url();
      const method = route.request().method();

      // Unread count
      if (url.endsWith('/api/files/v1/unread')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ unread_count: 1 }),
        });
        return;
      }

      // List endpoint (exact /api/files/v1)
      if (url.endsWith('/api/files/v1')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(mockFilesList),
        });
        return;
      }

      // Sticky toggle endpoint
      if (url.includes('/sticky')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', is_sticky: true }),
        });
        return;
      }

      // Delete endpoint
      if (method === 'DELETE') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'deleted' }),
        });
        return;
      }

      // Missing file test case
      if (url.includes('f4missing') || url.includes('3000')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(mockDetailMissingFile),
        });
        return;
      }

      // Default bundle detail
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mockDetailMarkdown),
      });
    });
  });

  test('displays Files tab with unread count badge in Navbar', async ({ page }) => {
    await page.goto('/');
    const filesTab = page.locator('header nav button:has-text("Files")');
    await expect(filesTab).toBeVisible();
    await expect(filesTab.locator('span:has-text("1")')).toBeVisible();
  });

  test('navigates to Files tab and lists file bundles with sticky & new badges', async ({ page }) => {
    await page.goto('/');
    await page.locator('header nav button:has-text("Files")').click();

    // Verify URL hash updated
    await expect(page).toHaveURL(/.*#\/files/);

    // Verify header and endpoint with actual station node ID
    await expect(page.locator('h1:has-text("File Bundles")')).toBeVisible();
    await expect(page.locator('code', { hasText: 'dtn://f4jxq/files' })).toBeVisible();

    // Verify items in list
    await expect(page.locator('text=dtn://f4abc/files')).toBeVisible();
    await expect(page.locator('span:has-text("NEW")')).toBeVisible();

    await expect(page.locator('text=dtn://f4def/files')).toBeVisible();
    await expect(page.getByText('STICKY', { exact: true })).toBeVisible();
  });

  test('filters file bundles with search query', async ({ page }) => {
    await page.goto('/#/files');

    const searchInput = page.locator('input[placeholder*="Search by source EID"]');
    await searchInput.fill('f4def');

    // Only f4def should be shown
    await expect(page.locator('text=dtn://f4def/files')).toBeVisible();
    await expect(page.locator('text=dtn://f4abc/files')).not.toBeVisible();

    // Clear search
    await searchInput.fill('');
    await expect(page.locator('text=dtn://f4abc/files')).toBeVisible();
  });

  test('opens bundle detail (Level 2), renders Markdown with emoji & embedded Data-URI image', async ({ page }) => {
    await page.goto('/#/files');

    // Click on first bundle
    await page.locator('text=dtn://f4abc/files').click();

    // Verify URL hash updated to detail
    await expect(page).toHaveURL(/.*#\/files\/.+/);

    // Verify Level 2 headers
    await expect(page.locator('button:has-text("Back to Files List")')).toBeVisible();
    await expect(page.locator('span:has-text("Bundle Headers")')).toBeVisible();
    await expect(page.locator('text=dtn://f4abc/files')).toBeVisible();
    await expect(page.locator('text=dtn://f4jxq/files')).toBeVisible();

    // Verify Markdown rendered content
    await expect(page.locator('h1:has-text("Hamradio Weather Report 📡🛰️")')).toBeVisible();
    await expect(page.locator('text=QTH Paris sunny 21°C.')).toBeVisible();
    await expect(page.locator('text=73 de F4ABC')).toBeVisible();

    // Verify embedded Data-URI image is present in rendered HTML
    const renderedImg = page.locator('div.prose img');
    await expect(renderedImg).toBeVisible();
    await expect(renderedImg).toHaveAttribute('alt', 'Antenna');
    const src = await renderedImg.getAttribute('src');
    expect(src).toContain('data:image/png;base64,');

    // Test Back button restores list and hash
    await page.locator('button:has-text("Back to Files List")').click();
    await expect(page).toHaveURL(/.*#\/files/);
    await expect(page.locator('h1:has-text("File Bundles")')).toBeVisible();
  });

  test('toggles sticky status on a bundle in detail view', async ({ page }) => {
    await page.goto('/#/files/%5Bdtn%3A%2F%2Ff4abc%2F%2C%201000%2C%200%5D');

    // Click Sticky toggle button
    const stickyBtn = page.locator('button:has-text("Make Sticky")');
    await expect(stickyBtn).toBeVisible();
    await stickyBtn.click();

    // Should now show protected sticky state
    await expect(page.locator('button:has-text("Sticky (Protected)")')).toBeVisible();
  });

  test('clicking Reply navigates to Send tab with pre-filled destination', async ({ page }) => {
    await page.goto('/#/files/%5Bdtn%3A%2F%2Ff4abc%2F%2C%201000%2C%200%5D');

    // Click Reply button
    await page.locator('button:has-text("Reply")').click();

    // Check we navigated to Send Bundle view with destination pre-filled
    await expect(page).toHaveURL(/.*#\/send\?dest=dtn%3A%2F%2Ff4abc%2Ffiles/);
    await expect(page.locator('h2:has-text("Generic Bundle Dispatcher")')).toBeVisible();
    const destInput = page.locator('input[placeholder*="dtn://statb/incoming"]');
    await expect(destInput).toHaveValue('dtn://f4abc/files');
  });

  test('displays degraded warning when payload file is missing on storage', async ({ page }) => {
    await page.goto('/#/files/%5Bdtn%3A%2F%2Ff4missing%2F%2C%203000%2C%200%5D');

    // Warning banner should be rendered
    await expect(page.locator('text=The payload file is missing from station storage')).toBeVisible();
  });

  test('deletes bundle from detail view and navigates back to list', async ({ page }) => {
    // Handle confirmation prompt
    page.on('dialog', (dialog) => dialog.accept());

    await page.goto('/#/files/%5Bdtn%3A%2F%2Ff4abc%2F%2C%201000%2C%200%5D');

    // Click Delete button
    await page.locator('button:has-text("Delete")').click();

    // Should return to list view
    await expect(page).toHaveURL(/.*#\/files/);
    await expect(page.locator('h1:has-text("File Bundles")')).toBeVisible();
  });

  test('uses sanitized dynamic MIME type and untyped fallback for audio player', async ({ page }) => {
    const audioCases = [
      { id: 'audio-wav', mimeType: 'audio/wav', expectedType: 'audio/wav' },
      { id: 'audio-mp3', mimeType: 'audio/mpeg', expectedType: 'audio/mpeg' },
      { id: 'audio-flac', mimeType: 'audio/flac', expectedType: 'audio/flac' },
      { id: 'audio-opus', mimeType: 'audio/ogg; codecs=opus', expectedType: 'audio/ogg; codecs=opus' },
      { id: 'audio-upper', mimeType: ' AUDIO/WAV ; charset=binary ', expectedType: 'audio/wav' },
      { id: 'audio-unsafe', mimeType: 'audio/wav" onclick="alert(1)', expectedType: null },
    ];

    const audioList = audioCases.map((c, idx) => ({
      id: c.id,
      source_eid: `dtn://f4aud${idx}/files`,
      destination_eid: 'dtn://f4jxq/files',
      creation_timestamp: 5000 + idx,
      lifetime_secs: 3600,
      expiry_timestamp: 1730764800,
      size: 2048,
      payload_path: `/tmp/files/${c.id}.bin`,
      mime_type: c.mimeType,
      is_sticky: false,
      is_read: false,
      created_at: '2026-12-19T12:00:00Z',
    }));

    const detailById = new Map(
      audioList.map((bundle) => [
        bundle.id,
        {
          bundle: { ...bundle, is_read: true },
          payload_preview: null,
          hex_dump: null,
          hex_dump_truncated: false,
          hop_count: null,
          file_missing: false,
        },
      ]),
    );

    await page.route(/\/api\/files\/v1(\/.*)?$/, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/files/v1/unread') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ unread: audioList.length, unread_count: audioList.length }),
        });
        return;
      }
      if (url.pathname === '/api/files/v1') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(audioList),
        });
        return;
      }
      if (url.pathname.endsWith('/payload')) {
        await route.fulfill({ status: 200, contentType: 'audio/wav', body: '' });
        return;
      }
      const id = decodeURIComponent(url.pathname.replace('/api/files/v1/', ''));
      const detail = detailById.get(id);
      await route.fulfill({
        status: detail ? 200 : 404,
        contentType: 'application/json',
        body: JSON.stringify(detail ?? { error: 'Not found' }),
      });
    });

    for (const c of audioCases) {
      await page.goto(`/#/files/${encodeURIComponent(c.id)}`);
      const expectedSrc = `/api/files/v1/${encodeURIComponent(c.id)}/payload`;
      const audioEl = page.locator('audio');
      await expect(audioEl).toBeVisible();
      await expect(audioEl).toHaveAttribute('controls', '');
      await expect(audioEl).toHaveAttribute('preload', 'metadata');

      const sources = audioEl.locator('source');
      if (c.expectedType !== null) {
        await expect(sources).toHaveCount(2);
        await expect(sources.nth(0)).toHaveAttribute('src', expectedSrc);
        await expect(sources.nth(0)).toHaveAttribute('type', c.expectedType);
        await expect(sources.nth(1)).toHaveAttribute('src', expectedSrc);
        expect(await sources.nth(1).getAttribute('type')).toBeNull();
        if (!c.expectedType.startsWith('audio/ogg')) {
          const allTypes = await sources.evaluateAll((els) =>
            els.map((el) => el.getAttribute('type')).filter((t): t is string => t !== null),
          );
          expect(allTypes.every((t) => !t.includes('audio/ogg'))).toBe(true);
        }
      } else {
        await expect(sources).toHaveCount(1);
        await expect(sources.nth(0)).toHaveAttribute('src', expectedSrc);
        expect(await sources.nth(0).getAttribute('type')).toBeNull();
      }
    }
  });

  test('renders bounded binary hex dump and hop count metadata in Level 2 detail view', async ({ page }) => {
    const binaryDetails: Record<string, unknown> = {
      'bin-small': {
        bundle: {
          id: 'bin-small',
          source_eid: 'dtn://f4bin/files',
          destination_eid: 'dtn://f4jxq/files',
          creation_timestamp: 6000,
          lifetime_secs: 3600,
          expiry_timestamp: 1730764800,
          size: 32,
          payload_path: '/tmp/files/small.bin',
          mime_type: 'application/octet-stream',
          is_sticky: false,
          is_read: true,
          created_at: '2026-12-19T12:00:00Z',
        },
        payload_preview: null,
        hex_dump: '00000000  de ad be ef 3c 73 63 72  69 70 74 3e 00 01 02 03  |....<script>....|\n',
        hex_dump_truncated: false,
        hop_count: { count: 3, limit: 16 },
        file_missing: false,
      },
      'bin-large': {
        bundle: {
          id: 'bin-large',
          source_eid: 'dtn://f4big/files',
          destination_eid: 'dtn://f4jxq/files',
          creation_timestamp: 6001,
          lifetime_secs: 3600,
          expiry_timestamp: 1730764800,
          size: 10240,
          payload_path: '/tmp/files/large.bin',
          mime_type: 'application/octet-stream',
          is_sticky: false,
          is_read: true,
          created_at: '2026-12-19T12:01:00Z',
        },
        payload_preview: null,
        hex_dump: '00000000  00 01 02 03 04 05 06 07  08 09 0a 0b 0c 0d 0e 0f  |................|\n',
        hex_dump_truncated: true,
        hop_count: { count: 0, limit: 8 },
        file_missing: false,
      },
      'bin-no-hop': {
        bundle: {
          id: 'bin-no-hop',
          source_eid: 'dtn://f4nohop/files',
          destination_eid: 'dtn://f4jxq/files',
          creation_timestamp: 6002,
          lifetime_secs: 3600,
          expiry_timestamp: 1730764800,
          size: 16,
          payload_path: '/tmp/files/nohop.bin',
          mime_type: 'application/octet-stream',
          is_sticky: false,
          is_read: true,
          created_at: '2026-12-19T12:02:00Z',
        },
        payload_preview: null,
        hex_dump: '00000000  aa bb cc dd                                       |....|\n',
        hex_dump_truncated: false,
        hop_count: null,
        file_missing: false,
      },
    };

    await page.route(/\/api\/files\/v1(\/.*)?$/, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/files/v1/unread') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ unread: 0, unread_count: 0 }),
        });
        return;
      }
      if (url.pathname === '/api/files/v1') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([]),
        });
        return;
      }
      const id = decodeURIComponent(url.pathname.replace('/api/files/v1/', ''));
      const detail = binaryDetails[id];
      await route.fulfill({
        status: detail ? 200 : 404,
        contentType: 'application/json',
        body: JSON.stringify(detail ?? { error: 'Not found' }),
      });
    });

    // 1. Small binary with hop_count 3/16 and literal <script> safely rendered as text
    await page.goto('/#/files/bin-small');
    const hexPre = page.locator('pre[data-testid="binary-hex-dump"]');
    await expect(hexPre).toBeVisible();
    await expect(hexPre).toContainText('de ad be ef');
    await expect(hexPre).toContainText('<script>');
    await expect(hexPre.locator('script')).toHaveCount(0);
    await expect(page.locator('text=Hex dump truncated to the first 4 KB')).toHaveCount(0);
    await expect(page.locator('[data-testid="file-hop-count"]')).toHaveText('3 / 16');

    // 2. Large truncated binary with hop_count 0/8
    await page.goto('/#/files/bin-large');
    await expect(page.locator('pre[data-testid="binary-hex-dump"]')).toBeVisible();
    await expect(page.locator('text=Hex dump truncated to the first 4 KB')).toBeVisible();
    await expect(page.locator('[data-testid="file-hop-count"]')).toHaveText('0 / 8');

    // 3. Binary without hop_count -> Hop Count row omitted
    await page.goto('/#/files/bin-no-hop');
    await expect(page.locator('pre[data-testid="binary-hex-dump"]')).toBeVisible();
    await expect(page.locator('[data-testid="file-hop-count"]')).toHaveCount(0);
  });
});
