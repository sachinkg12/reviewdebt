import { describe, it, expect, vi, beforeEach } from 'vitest';
import { guard } from './permission-guard.js';

// Mock @actions/core.warning so we don't pollute test output.
vi.mock('@actions/core', () => ({
  warning: vi.fn(),
}));

import * as core from '@actions/core';
const warningMock = core.warning as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  warningMock.mockReset();
});

describe('guard', () => {
  it('returns ok=true with the resolved value on success', async () => {
    const r = await guard('label', async () => 42);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe(42);
    expect(warningMock).not.toHaveBeenCalled();
  });

  it('catches a 403 error and returns ok=false with the status', async () => {
    const r = await guard('issues.createComment', async () => {
      const e: Error & { status?: number } = new Error('forbidden');
      e.status = 403;
      throw e;
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(403);
      expect(r.reason).toBe('forbidden');
    }
    expect(warningMock).toHaveBeenCalledOnce();
    expect(warningMock.mock.calls[0]![0]).toMatch(/permission denied \(403\)/);
  });

  it('catches a 401 error and returns ok=false with the status', async () => {
    const r = await guard('pulls.get', async () => {
      const e: Error & { status?: number } = new Error('unauthorized');
      e.status = 401;
      throw e;
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(401);
    }
    expect(warningMock.mock.calls[0]![0]).toMatch(/permission denied \(401\)/);
  });

  it('catches a non-HTTP error and returns ok=false with status=0', async () => {
    const r = await guard('label', async () => {
      throw new Error('boom');
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(0);
      expect(r.reason).toBe('boom');
    }
    expect(warningMock.mock.calls[0]![0]).toMatch(/error: boom/);
  });

  it('catches a non-Error throwable (e.g. a string) and returns ok=false', async () => {
    const r = await guard('label', async () => {
      // eslint-disable-next-line @typescript-eslint/no-throw-literal
      throw 'string-error';
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(0);
      expect(r.reason).toBe('string-error');
    }
  });

  it('includes the label in the warning message', async () => {
    await guard('my-custom-label', async () => {
      const e: Error & { status?: number } = new Error('nope');
      e.status = 403;
      throw e;
    });
    expect(warningMock.mock.calls[0]![0]).toMatch(/\[my-custom-label\]/);
  });
});
