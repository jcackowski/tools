/*
 * settings.js 1.0.0
 * Shared on/off settings for the userscripts in github.com/jcackowski/tools. MIT license.
 *
 * Each setting becomes an entry in the script manager's menu (the
 * Violentmonkey / Tampermonkey toolbar popup) showing its state, e.g.
 * "✅ Hide ads". Clicking it flips the setting, saves it, updates the entry in
 * place and tells the script, so changes apply without a reload. Changes made
 * in another tab arrive the same way.
 *
 * Load it with @require pointing at a tagged release, for example
 *   https://raw.githubusercontent.com/jcackowski/tools/settings-v1.0.0/userscripts/_shared/settings.js#sha256=<hex>
 * and grant the APIs it uses:
 *   @grant GM_getValue
 *   @grant GM_setValue
 *   @grant GM_registerMenuCommand
 *   @grant GM_unregisterMenuCommand
 *   @grant GM_addValueChangeListener
 * then take a reference straight away, before another script on the page can
 * replace the global with a different version:
 *   const settingsLib = globalThis.jcSettings;
 *
 * settingsLib.create(definitions, { onChange })
 *   - definitions  { key: { label, default } } in menu order. label is the
 *                  menu text; default is the value until the user changes it.
 *   - onChange     (key, value) => void, called after a setting changes here
 *                  or in another tab. Optional.
 *   Returns { get(key), values }, where values is a live, read-only object of
 *   every setting.
 *
 * Values are stored per script under "setting:<key>". Menu entries are
 * updated in place by id (Violentmonkey 2.15.9+, Tampermonkey 5.0+); older
 * versions get the entry removed and added again instead.
 */

(() => {
    'use strict';

    const VERSION = '1.0.0';
    const STORAGE_PREFIX = 'setting:';
    const ON = '✅';
    const OFF = '❌';

    function create(definitions, { onChange } = {}) {
        const keys = Object.keys(definitions);
        const state = {};
        const menuIds = {};

        for (const key of keys) {
            state[key] = Boolean(GM_getValue(STORAGE_PREFIX + key, definitions[key].default));
        }

        function renderMenu(key) {
            const on = state[key];
            const caption = `${on ? ON : OFF} ${definitions[key].label}`;
            const options = {
                id: `jcs-${key}`,
                title: on ? 'On. Click to turn off.' : 'Off. Click to turn on.',
                autoClose: false,
            };
            const returned = GM_registerMenuCommand(caption, () => set(key, !state[key]), options);
            if (menuIds[key] !== undefined && returned !== options.id && menuIds[key] !== returned) {
                // This manager doesn't update by id: drop the old entry.
                GM_unregisterMenuCommand(menuIds[key]);
            }
            menuIds[key] = returned;
        }

        function apply(key, value) {
            if (state[key] === value) return;
            state[key] = value;
            renderMenu(key);
            onChange?.(key, value);
        }

        function set(key, value) {
            GM_setValue(STORAGE_PREFIX + key, value);
            apply(key, value);
        }

        for (const key of keys) {
            renderMenu(key);
            if (typeof GM_addValueChangeListener === 'function') {
                GM_addValueChangeListener(STORAGE_PREFIX + key, (name, oldValue, newValue, remote) => {
                    if (remote) apply(key, Boolean(newValue));
                });
            }
        }

        const values = new Proxy(state, {
            set: () => false,
            deleteProperty: () => false,
        });

        return {
            get: (key) => state[key],
            values,
        };
    }

    globalThis.jcSettings = Object.freeze({ version: VERSION, create });
})();
