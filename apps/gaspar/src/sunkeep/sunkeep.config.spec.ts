import { describe, expect, it } from 'vitest';
import { resolveStartupEnabled } from './sunkeep.config.js';

describe('resolveStartupEnabled', () => {
	it('starts enabled when nothing is stored', () => {
		expect(resolveStartupEnabled(true, null)).toBe(true);
	});

	it('stays disabled across restarts after a manual disable', () => {
		expect(resolveStartupEnabled(true, 'false')).toBe(false);
	});

	it('starts enabled after a manual enable', () => {
		expect(resolveStartupEnabled(true, 'true')).toBe(true);
	});

	it('treats SUNKEEP_ENABLED=false as a kill switch over a stored enable', () => {
		expect(resolveStartupEnabled(false, 'true')).toBe(false);
		expect(resolveStartupEnabled(false, null)).toBe(false);
	});
});
