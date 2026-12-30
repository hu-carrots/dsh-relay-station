/* @local/dsh-relay-station — 侧边栏可视化控制台（DSH 客户端插件，无构建步骤） */
(function () {
  if (typeof window === 'undefined' || !window.__ModuleLoader__ || typeof window.__ModuleLoader__.load !== 'function') return

  window.__ModuleLoader__.load({
    id: '@local/dsh-relay-station',
    factory(require) {
      const React = require('react')
      const h = React.createElement
      const { useState, useEffect, useMemo, useRef, useCallback } = React

      const PANEL_ID = 'relay-station-panel'
      const API_BASE = '/plugins/dsh-relay-station'
      const LAST_CHECK_KEY = 'dsh.relay-station.last-check.v1'

      const API_OPTIONS = [
        { value: 'openai-completions', label: 'OpenAI 兼容（/chat/completions）' },
        { value: 'openai-responses', label: 'OpenAI Responses（/responses）' },
        { value: 'anthropic-messages', label: 'Anthropic Messages' },
        { value: 'google-generative-ai', label: 'Google Gemini' },
      ]

      const STYLES = `
.rs-root, .rs-root * { box-sizing: border-box; }
.rs-root {
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  background-color: var(--dsw-alias-bg-base, #0f1116);
  background-image:
    radial-gradient(900px 420px at 8% -8%, color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 14%, transparent), transparent 65%),
    radial-gradient(700px 360px at 100% 0%, color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 7%, transparent), transparent 70%);
  color: var(--dsw-alias-label-primary, #e8eaf0);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  line-height: 1.5;
}
.rs-root::-webkit-scrollbar { width: 10px; height: 10px; }
.rs-root::-webkit-scrollbar-thumb { background: var(--dsw-alias-border-l2, rgba(128,128,128,.28)); border-radius: 999px; border: 3px solid transparent; background-clip: padding-box; }
.rs-root::-webkit-scrollbar-track { background: transparent; }
.rs-shell { max-width: 1120px; margin: 0 auto; padding: 28px 28px 64px; display: flex; flex-direction: column; gap: 18px; }
.rs-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.rs-brand { display: flex; align-items: center; gap: 14px; min-width: 0; }
.rs-logo {
  width: 46px; height: 46px; border-radius: 14px; display: grid; place-items: center; color: #fff; flex: none;
  background: linear-gradient(135deg, var(--dsw-alias-brand-primary, #4d8bff), color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 55%, #7c5cff));
  box-shadow: 0 8px 24px color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 28%, transparent), inset 0 1px 0 rgba(255,255,255,.25);
}
.rs-title { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -.01em; }
.rs-subtitle { margin: 2px 0 0; font-size: 12px; color: var(--dsw-alias-label-tertiary, #8b93a3); }
.rs-header-actions { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
.rs-status { display: inline-flex; align-items: center; gap: 7px; padding: 6px 11px; border-radius: 999px; font-size: 12px; font-weight: 550; border: 1px solid transparent; white-space: nowrap; }
.rs-status-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 18%, transparent); }
.rs-status.ok { color: var(--dsw-alias-state-success-primary, #2fb36d); background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2fb36d) 12%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2fb36d) 26%, transparent); }
.rs-status.warn { color: var(--dsw-alias-state-warn-primary, #e0a43a); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e0a43a) 12%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e0a43a) 26%, transparent); }
.rs-status.err { color: var(--dsw-alias-state-error-primary, #e5534b); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5534b) 12%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5534b) 26%, transparent); }
.rs-status.idle { color: var(--dsw-alias-label-secondary, #a8b0c0); background: color-mix(in srgb, var(--dsw-alias-label-primary, #e8eaf0) 7%, transparent); border-color: var(--dsw-alias-border-l1, rgba(128,128,128,.16)); }
.rs-btn {
  appearance: none; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.28)); background: var(--dsw-alias-bg-layer-2, rgba(255,255,255,.04));
  color: var(--dsw-alias-label-primary, #e8eaf0); font: inherit; font-size: 12.5px; font-weight: 550; border-radius: 9px; padding: 8px 13px;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; cursor: pointer; white-space: nowrap;
  transition: background .15s ease, border-color .15s ease, transform .1s ease, opacity .15s ease, filter .15s ease;
}
.rs-btn:hover:not(:disabled) { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 55%, var(--dsw-alias-border-l2, rgba(128,128,128,.28))); background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,.06)); }
.rs-btn:active:not(:disabled) { transform: translateY(1px); }
.rs-btn:disabled { opacity: .48; cursor: not-allowed; }
.rs-btn:focus-visible, .rs-input:focus-visible, .rs-select:focus-visible, .rs-model-row:focus-visible { outline: 2px solid color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 60%, transparent); outline-offset: 1px; }
.rs-btn-primary { color: #fff; border-color: transparent; background: linear-gradient(135deg, #4c6ef5, #6d4aff); box-shadow: 0 6px 18px rgba(76, 110, 245, .30); }
.rs-btn-primary:hover:not(:disabled) { filter: brightness(1.08); border-color: transparent; background: linear-gradient(135deg, #4c6ef5, #6d4aff); }
.rs-btn-ghost { background: transparent; border-color: transparent; color: var(--dsw-alias-label-secondary, #a8b0c0); }
.rs-btn-ghost:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-label-primary, #e8eaf0) 7%, transparent); border-color: transparent; color: var(--dsw-alias-label-primary, #e8eaf0); }
.rs-btn-sm { padding: 5px 9px; font-size: 11.5px; border-radius: 7px; }
.rs-btn-icon { padding: 8px; width: 34px; height: 34px; }
.rs-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.rs-metric { background: var(--dsw-alias-bg-layer-1, #161a22); border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16)); border-radius: 14px; padding: 13px 14px; display: flex; align-items: center; gap: 11px; min-width: 0; }
.rs-metric-icon { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; flex: none; background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 10%, transparent); color: var(--dsw-alias-brand-primary, #4d8bff); }
.rs-metric-icon.ok { color: var(--dsw-alias-state-success-primary, #2fb36d); background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2fb36d) 11%, transparent); }
.rs-metric-icon.warn { color: var(--dsw-alias-state-warn-primary, #e0a43a); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e0a43a) 11%, transparent); }
.rs-metric-icon.err { color: var(--dsw-alias-state-error-primary, #e5534b); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5534b) 11%, transparent); }
.rs-metric-icon.idle { color: var(--dsw-alias-label-secondary, #a8b0c0); background: color-mix(in srgb, var(--dsw-alias-label-primary, #e8eaf0) 7%, transparent); }
.rs-metric-body { min-width: 0; flex: 1; }
.rs-metric-label { font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b93a3); white-space: nowrap; }
.rs-metric-value { margin-top: 2px; font-size: 15px; font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rs-metric-sub { font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #8b93a3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rs-grid { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); gap: 16px; align-items: start; }
.rs-col { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.rs-card { background: var(--dsw-alias-bg-layer-1, #161a22); border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16)); border-radius: 16px; padding: 18px; box-shadow: 0 10px 30px rgba(0,0,0,.10); min-width: 0; }
.rs-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.rs-card-title-wrap { display: flex; align-items: center; gap: 9px; min-width: 0; }
.rs-step { width: 24px; height: 24px; border-radius: 8px; display: grid; place-items: center; font-size: 10.5px; font-weight: 700; letter-spacing: .04em; color: var(--dsw-alias-brand-primary, #4d8bff); background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 12%, transparent); flex: none; }
.rs-card-title { margin: 0; font-size: 14px; font-weight: 620; letter-spacing: -.005em; }
.rs-card-desc { margin: 3px 0 0; font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #8b93a3); }
.rs-card-extra { display: flex; align-items: center; gap: 6px; flex: none; }
.rs-form-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 13px; }
.rs-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.rs-field-full { grid-column: 1 / -1; }
.rs-label { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; font-weight: 550; color: var(--dsw-alias-label-secondary, #a8b0c0); }
.rs-label-hint { font-size: 10.5px; font-weight: 400; color: var(--dsw-alias-label-tertiary, #8b93a3); }
.rs-input, .rs-select { width: 100%; height: 38px; padding: 0 11px; border-radius: 9px; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.24)); background: var(--dsw-alias-bg-base, #0f1116); color: var(--dsw-alias-label-primary, #e8eaf0); font: inherit; font-size: 13px; transition: border-color .15s ease, box-shadow .15s ease; }
.rs-input::placeholder { color: var(--dsw-alias-label-tertiary, #8b93a3); opacity: .75; }
.rs-input:hover, .rs-select:hover { border-color: color-mix(in srgb, var(--dsw-alias-label-primary, #e8eaf0) 26%, var(--dsw-alias-border-l2, rgba(128,128,128,.24))); }
.rs-input:focus, .rs-select:focus { outline: none; border-color: var(--dsw-alias-brand-primary, #4d8bff); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 16%, transparent); }
.rs-input-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.rs-select { appearance: none; padding-right: 30px; background-image: linear-gradient(45deg, transparent 50%, var(--dsw-alias-label-tertiary, #8b93a3) 50%), linear-gradient(135deg, var(--dsw-alias-label-tertiary, #8b93a3) 50%, transparent 50%); background-position: calc(100% - 16px) 16px, calc(100% - 11px) 16px; background-size: 5px 5px, 5px 5px; background-repeat: no-repeat; cursor: pointer; }
.rs-input-wrap { position: relative; display: flex; align-items: center; }
.rs-input-wrap .rs-input { padding-right: 42px; }
.rs-input-icon-btn { position: absolute; right: 5px; top: 50%; transform: translateY(-50%); width: 29px; height: 29px; border: 0; border-radius: 7px; background: transparent; color: var(--dsw-alias-label-tertiary, #8b93a3); display: grid; place-items: center; cursor: pointer; }
.rs-input-icon-btn:hover { color: var(--dsw-alias-label-primary, #e8eaf0); background: color-mix(in srgb, var(--dsw-alias-label-primary, #e8eaf0) 8%, transparent); }
.rs-help { font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b93a3); line-height: 1.45; }
.rs-help-lock { display: inline-flex; align-items: center; gap: 4px; color: var(--dsw-alias-state-success-primary, #2fb36d); }
.rs-form-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 14px; }
.rs-banner { display: flex; align-items: flex-start; gap: 8px; padding: 9px 11px; border-radius: 10px; font-size: 12px; line-height: 1.5; border: 1px solid transparent; margin-top: 12px; word-break: break-word; color: var(--dsw-alias-label-primary, #e8eaf0); }
.rs-banner-icon { flex: none; margin-top: 2px; display: grid; place-items: center; }
.rs-banner-text { min-width: 0; flex: 1; }
.rs-banner.ok { background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2fb36d) 10%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2fb36d) 24%, transparent); }
.rs-banner.ok .rs-banner-icon { color: var(--dsw-alias-state-success-primary, #2fb36d); }
.rs-banner.warn { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e0a43a) 10%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e0a43a) 24%, transparent); }
.rs-banner.warn .rs-banner-icon { color: var(--dsw-alias-state-warn-primary, #e0a43a); }
.rs-banner.err { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5534b) 10%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5534b) 24%, transparent); }
.rs-banner.err .rs-banner-icon { color: var(--dsw-alias-state-error-primary, #e5534b); }
.rs-banner.info { background: color-mix(in srgb, var(--dsw-alias-label-primary, #e8eaf0) 5%, transparent); border-color: var(--dsw-alias-border-l1, rgba(128,128,128,.16)); }
.rs-banner.info .rs-banner-icon { color: var(--dsw-alias-label-secondary, #a8b0c0); }
.rs-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 2px; }
.rs-chip { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; padding: 4px 6px 4px 9px; border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 10%, transparent); border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 24%, transparent); color: var(--dsw-alias-label-primary, #e8eaf0); font-size: 11.5px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.rs-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rs-chip button { border: 0; background: transparent; color: inherit; opacity: .65; cursor: pointer; padding: 0; width: 17px; height: 17px; display: grid; place-items: center; border-radius: 5px; flex: none; }
.rs-chip button:hover { opacity: 1; background: color-mix(in srgb, var(--dsw-alias-label-primary, #e8eaf0) 12%, transparent); }
.rs-manual-row { display: flex; gap: 8px; margin-top: 12px; }
.rs-manual-row .rs-input { flex: 1; min-width: 0; }
.rs-model-toolbar { display: flex; align-items: center; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
.rs-search { position: relative; flex: 1; min-width: 140px; }
.rs-search > svg { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--dsw-alias-label-tertiary, #8b93a3); pointer-events: none; }
.rs-search .rs-input { padding-left: 31px; height: 34px; font-size: 12px; }
.rs-model-list { margin-top: 10px; border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16)); border-radius: 11px; background: var(--dsw-alias-bg-base, #0f1116); max-height: 286px; overflow-y: auto; }
.rs-model-list::-webkit-scrollbar, .rs-timeline::-webkit-scrollbar { width: 8px; }
.rs-model-list::-webkit-scrollbar-thumb, .rs-timeline::-webkit-scrollbar-thumb { background: var(--dsw-alias-border-l2, rgba(128,128,128,.28)); border-radius: 999px; border: 2px solid transparent; background-clip: padding-box; }
.rs-model-row { width: 100%; display: flex; align-items: center; gap: 9px; padding: 8px 10px; cursor: pointer; border: 0; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.10)); background: transparent; color: inherit; font: inherit; text-align: left; transition: background .12s ease; }
.rs-model-row:last-child { border-bottom: 0; }
.rs-model-row:hover { background: color-mix(in srgb, var(--dsw-alias-label-primary, #e8eaf0) 4%, transparent); }
.rs-model-row.selected { background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 9%, transparent); }
.rs-checkbox { width: 16px; height: 16px; border-radius: 5px; border: 1.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,.34)); display: grid; place-items: center; flex: none; color: #fff; transition: all .12s ease; }
.rs-model-row.selected .rs-checkbox { background: var(--dsw-alias-brand-primary, #4d8bff); border-color: var(--dsw-alias-brand-primary, #4d8bff); }
.rs-model-id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
.rs-badge { display: inline-flex; align-items: center; padding: 1.5px 6px; border-radius: 5px; font-size: 10px; font-weight: 550; color: var(--dsw-alias-label-tertiary, #8b93a3); background: color-mix(in srgb, var(--dsw-alias-label-primary, #e8eaf0) 7%, transparent); white-space: nowrap; flex: none; }
.rs-badge-brand { color: var(--dsw-alias-brand-primary, #4d8bff); background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 12%, transparent); }
.rs-empty { padding: 22px 14px; text-align: center; font-size: 12px; color: var(--dsw-alias-label-tertiary, #8b93a3); line-height: 1.55; }
.rs-empty-title { font-size: 12.5px; font-weight: 550; color: var(--dsw-alias-label-secondary, #a8b0c0); margin-bottom: 3px; }
.rs-route-model { display: flex; align-items: center; gap: 9px; padding: 9px 10px; border-radius: 10px; background: var(--dsw-alias-bg-base, #0f1116); border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.14)); }
.rs-route-model + .rs-route-model, .rs-model-result + .rs-route-model { margin-top: 7px; }
.rs-route-model-main { flex: 1; min-width: 0; }
.rs-route-model-name { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rs-route-model-meta { display: flex; gap: 5px; margin-top: 4px; flex-wrap: wrap; }
.rs-model-result { margin-top: 7px; font-size: 11.5px; padding: 6px 9px; border-radius: 8px; word-break: break-word; }
.rs-model-result.ok { color: var(--dsw-alias-state-success-primary, #2fb36d); background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2fb36d) 8%, transparent); }
.rs-model-result.err { color: var(--dsw-alias-state-error-primary, #e5534b); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5534b) 8%, transparent); }
.rs-savebar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 14px; border-radius: 13px; background: var(--dsw-alias-bg-layer-1, #161a22); border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16)); }
.rs-savebar-info { display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #8b93a3); }
.rs-dirty-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-warn-primary, #e0a43a); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e0a43a) 16%, transparent); }
.rs-kv { display: flex; flex-direction: column; gap: 9px; }
.rs-kv-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; font-size: 12px; }
.rs-kv-key { color: var(--dsw-alias-label-tertiary, #8b93a3); flex: none; }
.rs-kv-val { color: var(--dsw-alias-label-primary, #e8eaf0); text-align: right; word-break: break-all; min-width: 0; }
.rs-kv-val.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; }
.rs-timeline { display: flex; flex-direction: column; max-height: 250px; overflow-y: auto; }
.rs-event { display: flex; gap: 9px; padding: 7px 0; }
.rs-event + .rs-event { border-top: 1px dashed var(--dsw-alias-border-l1, rgba(128,128,128,.14)); }
.rs-event-dot { width: 7px; height: 7px; border-radius: 50%; margin-top: 5px; flex: none; background: var(--dsw-alias-label-tertiary, #8b93a3); }
.rs-event-dot.success { background: var(--dsw-alias-state-success-primary, #2fb36d); }
.rs-event-dot.warn { background: var(--dsw-alias-state-warn-primary, #e0a43a); }
.rs-event-dot.error { background: var(--dsw-alias-state-error-primary, #e5534b); }
.rs-event-body { min-width: 0; flex: 1; }
.rs-event-msg { font-size: 11.5px; color: var(--dsw-alias-label-secondary, #a8b0c0); word-break: break-word; line-height: 1.45; }
.rs-event-time { font-size: 10px; color: var(--dsw-alias-label-tertiary, #8b93a3); margin-top: 1px; font-variant-numeric: tabular-nums; }
.rs-guide-step { display: flex; gap: 10px; align-items: flex-start; padding: 6px 0; }
.rs-guide-num { width: 19px; height: 19px; border-radius: 50%; display: grid; place-items: center; flex: none; font-size: 10px; font-weight: 700; color: var(--dsw-alias-brand-primary, #4d8bff); background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8bff) 12%, transparent); margin-top: 1px; }
.rs-guide-text { font-size: 12px; color: var(--dsw-alias-label-secondary, #a8b0c0); line-height: 1.55; }
.rs-guide-text strong { color: var(--dsw-alias-label-primary, #e8eaf0); font-weight: 600; }
.rs-footer { text-align: center; font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #8b93a3); padding-top: 2px; }
.rs-loading { min-height: 62vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; color: var(--dsw-alias-label-tertiary, #8b93a3); font-size: 12.5px; }
.rs-spin { animation: rs-spin 1s linear infinite; }
@keyframes rs-spin { to { transform: rotate(360deg); } }
@media (max-width: 920px) {
  .rs-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rs-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 620px) {
  .rs-shell { padding: 18px 14px 48px; }
  .rs-form-grid { grid-template-columns: minmax(0, 1fr); }
  .rs-metrics { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) {
  .rs-spin { animation: none; }
  .rs-btn { transition: none; }
}
`

      // --------------------------------------------------------------------- //
      // 小工具
      // --------------------------------------------------------------------- //

      function resolveRequestUrl(logical, base) {
        const raw = String(logical || '').replace(/^\/+/, '')
        if (typeof document === 'undefined' || !document.baseURI) return `/${raw}`
        try {
          const url = new URL(raw, base || document.baseURI)
          return url.pathname + url.search
        } catch {
          return `/${raw}`
        }
      }

      function apiPath(suffix) {
        return resolveRequestUrl(API_BASE + suffix)
      }

      async function requestJson(suffix, options = {}) {
        const { method = 'GET', body, timeoutMs = 30000 } = options
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined
        try {
          const headers = { accept: 'application/json' }
          if (body !== undefined) headers['content-type'] = 'application/json'
          const response = await fetch(apiPath(suffix), {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            credentials: 'same-origin',
            cache: 'no-store',
            signal: controller ? controller.signal : undefined,
          })
          const text = await response.text()
          let data
          try { data = text ? JSON.parse(text) : {} } catch { data = undefined }
          if (!data || typeof data !== 'object') return { ok: false, error: `服务返回了非 JSON 响应（HTTP ${response.status}）` }
          if (!response.ok && data.ok !== false) data.ok = false
          if (!response.ok && !data.error) data.error = `请求失败（HTTP ${response.status}）`
          return data
        } catch (error) {
          if (error && error.name === 'AbortError') return { ok: false, error: '请求超时，请稍后重试' }
          return { ok: false, error: '无法连接插件服务，请确认插件已启用并刷新页面' }
        } finally {
          if (timer) clearTimeout(timer)
        }
      }

      function emptyForm() {
        return { displayName: '', baseURL: '', api: 'openai-completions', apiKey: '', selected: [] }
      }

      function formFromConfig(config) {
        const c = config && typeof config === 'object' ? config : {}
        const selected = []
        for (const model of Array.isArray(c.models) ? c.models : []) {
          const id = typeof model === 'string' ? model.trim() : (model && typeof model.id === 'string' ? model.id.trim() : '')
          if (id && !selected.includes(id)) selected.push(id)
        }
        return {
          displayName: typeof c.displayName === 'string' ? c.displayName : '',
          baseURL: typeof c.baseURL === 'string' ? c.baseURL : '',
          api: API_OPTIONS.some(option => option.value === c.api) ? c.api : 'openai-completions',
          apiKey: '',
          selected,
        }
      }

      function formKey(form) {
        return JSON.stringify([form.displayName, form.baseURL, form.api, form.selected])
      }

      function modelsFromConfig(config) {
        const out = []
        for (const model of Array.isArray(config && config.models) ? config.models : []) {
          if (typeof model === 'string' && model.trim()) out.push({ id: model.trim() })
          else if (model && typeof model === 'object' && typeof model.id === 'string' && model.id.trim()) out.push({ ...model, id: model.id.trim() })
        }
        return out
      }

      function mergeStatusModels(server) {
        const configModels = modelsFromConfig(server && server.config)
        const statusIds = Array.isArray(server && server.status && server.status.models)
          ? server.status.models.filter(id => typeof id === 'string' && id.trim())
          : []
        const known = new Set(configModels.map(model => model.id))
        const out = configModels.slice()
        for (const id of statusIds) {
          if (!known.has(id)) {
            known.add(id)
            out.push({ id })
          }
        }
        return out
      }

      function apiLabel(api) {
        const found = API_OPTIONS.find(option => option.value === api)
        return found ? found.label.replace(/（.*）$/, '') : (api || 'OpenAI 兼容')
      }

      function keySourceLabel(source) {
        if (source === 'credential') return 'DSH 凭据存储'
        if (source === 'env') return '环境变量'
        if (source === 'file') return '配置文件（保存后迁移到凭据存储）'
        return '未配置'
      }

      function formatCompact(n) {
        if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return ''
        if (n >= 1000000) return `${(n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1)}M`
        if (n >= 1000) return `${Math.round(n / 1000)}K`
        return String(n)
      }

      function formatTime(iso) {
        try {
          const date = new Date(iso)
          if (Number.isNaN(date.getTime())) return ''
          const now = new Date()
          const pad = (value) => String(value).padStart(2, '0')
          const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
          const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
          return sameDay ? time : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
        } catch {
          return ''
        }
      }

      function readLastCheck() {
        try {
          const raw = window.localStorage.getItem(LAST_CHECK_KEY)
          if (!raw) return null
          const data = JSON.parse(raw)
          if (data && typeof data.latencyMs === 'number') return data
        } catch { /* ignore */ }
        return null
      }

      function writeLastCheck(data) {
        try { window.localStorage.setItem(LAST_CHECK_KEY, JSON.stringify(data)) } catch { /* ignore */ }
      }

      function getStatusInfo(server, loadError, loading) {
        if (loadError && !server) return { tone: 'err', label: '接口不可用' }
        if (!server) return { tone: 'idle', label: '连接中' }
        const status = server.status || {}
        if (status.ok) {
          if (server.keyConfigured) return { tone: 'ok', label: '运行中' }
          return { tone: 'warn', label: '待配置密钥' }
        }
        if (status.stage === 'starting' || loading) return { tone: 'idle', label: '加载中' }
        return { tone: 'err', label: '未就绪' }
      }

      function backToConversation(ctx) {
        try {
          const layout = ctx && typeof ctx.get === 'function' ? ctx.get('layout') : (ctx && ctx.layout)
          if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null)
        } catch { /* ignore */ }
      }

      // --------------------------------------------------------------------- //
      // 图标
      // --------------------------------------------------------------------- //

      function Icon({ name, size = 16, className }) {
        const common = {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, className,
        }
        switch (name) {
          case 'refresh':
            return h('svg', common, h('path', { d: 'M21 12a9 9 0 1 1-2.64-6.36' }), h('path', { d: 'M21 3v6h-6' }))
          case 'eye':
            return h('svg', common, h('path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z' }), h('circle', { cx: 12, cy: 12, r: 3 }))
          case 'eyeOff':
            return h('svg', common, h('path', { d: 'M3 3l18 18' }), h('path', { d: 'M10.6 5.2A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-3.2 4.2' }), h('path', { d: 'M6.5 6.6A18 18 0 0 0 2 12s3.5 7 10 7c1.7 0 3.2-.4 4.5-1' }), h('path', { d: 'M9.9 9.9a3 3 0 0 0 4.2 4.2' }))
          case 'search':
            return h('svg', common, h('circle', { cx: 11, cy: 11, r: 7 }), h('path', { d: 'M21 21l-4.3-4.3' }))
          case 'check':
            return h('svg', common, h('path', { d: 'M20 6L9 17l-5-5' }))
          case 'x':
            return h('svg', common, h('path', { d: 'M18 6L6 18M6 6l12 12' }))
          case 'arrowLeft':
            return h('svg', common, h('path', { d: 'M19 12H5M12 19l-7-7 7-7' }))
          case 'plus':
            return h('svg', common, h('path', { d: 'M12 5v14M5 12h14' }))
          case 'save':
            return h('svg', common, h('path', { d: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z' }), h('path', { d: 'M17 21v-8H7v8M7 3v5h8' }))
          case 'play':
            return h('svg', common, h('path', { d: 'M8 5v14l11-7z', fill: 'currentColor', stroke: 'none' }))
          case 'shield':
            return h('svg', common, h('path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }))
          case 'link':
            return h('svg', common, h('path', { d: 'M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1' }), h('path', { d: 'M14 11a5 5 0 0 0-7.1-.1l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1' }))
          case 'key':
            return h('svg', common, h('circle', { cx: 7.5, cy: 15.5, r: 4.5 }), h('path', { d: 'M10.7 12.3L20 3M15 8l3 3M18 5l2 2' }))
          case 'activity':
            return h('svg', common, h('path', { d: 'M22 12h-4l-3 9L9 3l-3 9H2' }))
          case 'alert':
            return h('svg', common, h('path', { d: 'M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z' }), h('path', { d: 'M12 9v4M12 17h.01' }))
          case 'sparkles':
            return h('svg', common, h('path', { d: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z' }), h('path', { d: 'M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z' }))
          case 'server':
            return h('svg', common, h('rect', { x: 4, y: 4, width: 16, height: 6, rx: 1.5 }), h('rect', { x: 4, y: 14, width: 16, height: 6, rx: 1.5 }), h('path', { d: 'M8 7h.01M8 17h.01' }))
          case 'loader':
            return h('svg', common, h('circle', { cx: 12, cy: 12, r: 9, strokeDasharray: '42 20' }))
          default:
            return h('svg', common, h('circle', { cx: 12, cy: 12, r: 8 }))
        }
      }

      function RelayIcon({ size = 20, active = false } = {}) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
          style: { display: 'block', opacity: active ? 1 : 0.88 },
        },
          h('circle', { cx: 12, cy: 12, r: 2.5, fill: 'currentColor', stroke: 'none' }),
          h('path', { d: 'M13.8 10.2 17.4 6.6M13.8 13.8 17.4 17.4M10.2 12H4.6' }),
          h('circle', { cx: 18.6, cy: 5.4, r: 1.7 }),
          h('circle', { cx: 18.6, cy: 18.6, r: 1.7 }),
          h('circle', { cx: 3.6, cy: 12, r: 1.7 }),
        )
      }

      function StatusPill({ tone, label }) {
        return h('span', { className: `rs-status ${tone || 'idle'}` }, h('span', { className: 'rs-status-dot' }), label)
      }

      function Banner({ tone, icon, children }) {
        const iconName = icon || (tone === 'ok' ? 'check' : tone === 'err' ? 'alert' : tone === 'warn' ? 'alert' : 'sparkles')
        return h('div', { className: `rs-banner ${tone || 'info'}`, role: tone === 'err' ? 'alert' : 'status' },
          h('span', { className: 'rs-banner-icon' }, h(Icon, { name: iconName, size: 15 })),
          h('div', { className: 'rs-banner-text' }, children),
        )
      }

      function MetricCard({ icon, label, value, sub, tone }) {
        return h('div', { className: 'rs-metric' },
          h('div', { className: `rs-metric-icon ${tone || ''}` }, h(Icon, { name: icon, size: 17 })),
          h('div', { className: 'rs-metric-body' },
            h('div', { className: 'rs-metric-label' }, label),
            h('div', { className: 'rs-metric-value', title: value }, value),
            sub ? h('div', { className: 'rs-metric-sub', title: sub }, sub) : null,
          ),
        )
      }

      // --------------------------------------------------------------------- //
      // 主面板
      // --------------------------------------------------------------------- //

      function RelayPanel({ ctx }) {
        const [server, setServer] = useState(null)
        const [loading, setLoading] = useState(true)
        const [loadError, setLoadError] = useState('')
        const [refreshing, setRefreshing] = useState(false)
        const [form, setForm] = useState(emptyForm)
        const [baseline, setBaseline] = useState(emptyForm)
        const [showKey, setShowKey] = useState(false)
        const [discovering, setDiscovering] = useState(false)
        const [discoverResult, setDiscoverResult] = useState(null)
        const [discovered, setDiscovered] = useState(null)
        const [manualInput, setManualInput] = useState('')
        const [search, setSearch] = useState('')
        const [saving, setSaving] = useState(false)
        const [saveResult, setSaveResult] = useState(null)
        const [testing, setTesting] = useState('')
        const [modelResults, setModelResults] = useState({})
        const [lastCheck, setLastCheck] = useState(null)

        const dirty = useMemo(() => formKey(form) !== formKey(baseline), [form, baseline])
        const dirtyRef = useRef(false)
        dirtyRef.current = dirty

        const loadState = useCallback(async (silent = false) => {
          const res = await requestJson('/state', { timeoutMs: 15000 })
          if (res && res.ok && res.state) {
            setServer(res.state)
            setLoadError('')
            if (!dirtyRef.current) {
              const next = formFromConfig(res.state.config || {})
              setForm(next)
              setBaseline(next)
            }
          } else if (!silent) {
            setLoadError((res && res.error) || '读取插件状态失败')
          }
          setLoading(false)
        }, [])

        useEffect(() => {
          let alive = true
          const run = async (silent) => { if (alive) await loadState(silent) }
          run(false)
          const saved = readLastCheck()
          if (saved) setLastCheck(saved)
          const timer = setInterval(() => {
            if (typeof document === 'undefined' || document.visibilityState !== 'hidden') run(true)
          }, 9000)
          const onFocus = () => run(true)
          if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('focus', onFocus)
          return () => {
            alive = false
            clearInterval(timer)
            if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('focus', onFocus)
          }
        }, [loadState])

        const handleRefresh = useCallback(async () => {
          setRefreshing(true)
          try { await loadState(false) } finally { setRefreshing(false) }
        }, [loadState])

        const config = server && server.config ? server.config : {}
        const status = server && server.status ? server.status : {}
        const keyConfigured = Boolean(server && server.keyConfigured)
        const meta = server && server.meta ? server.meta : {}
        const events = Array.isArray(server && server.events) ? server.events : []
        const savedModels = useMemo(() => mergeStatusModels(server), [server])
        const routeReady = Boolean(status.ok)
        const canTest = Boolean(routeReady && keyConfigured)
        const statusInfo = getStatusInfo(server, loadError, loading)

        const onDisplayNameChange = (value) => { setForm(prev => ({ ...prev, displayName: value })); setSaveResult(null) }
        const onKeyChange = (value) => { setForm(prev => ({ ...prev, apiKey: value })); setSaveResult(null) }
        const onBaseURLChange = (value) => {
          setForm(prev => ({ ...prev, baseURL: value }))
          setDiscovered(null)
          setDiscoverResult(null)
          setSaveResult(null)
        }
        const onApiChange = (value) => {
          setForm(prev => ({ ...prev, api: value }))
          setDiscovered(null)
          setDiscoverResult(null)
          setSaveResult(null)
        }

        const handleDiscover = async () => {
          if (discovering || saving) return
          const url = form.baseURL.trim()
          if (!url) { setDiscoverResult({ ok: false, error: '请先填写 Base URL' }); return }
          if (!form.apiKey.trim() && !keyConfigured) { setDiscoverResult({ ok: false, error: '请先填写 API Key，再检测连接' }); return }
          setDiscovering(true)
          setDiscoverResult(null)
          try {
            const res = await requestJson('/discover', {
              method: 'POST',
              body: { baseURL: url, api: form.api, apiKey: form.apiKey.trim() || undefined },
              timeoutMs: 30000,
            })
            if (res && res.ok) {
              const models = Array.isArray(res.models) ? res.models : []
              setDiscovered(models)
              const result = { ok: true, message: res.message || `连接成功，发现 ${models.length} 个模型`, latencyMs: res.latencyMs, count: models.length }
              setDiscoverResult(result)
              const check = { at: Date.now(), latencyMs: typeof res.latencyMs === 'number' ? res.latencyMs : null, count: models.length, kind: 'discover', baseURL: url }
              setLastCheck(check)
              writeLastCheck(check)
            } else {
              setDiscoverResult({ ok: false, error: (res && res.error) || '检测失败，请检查网络和配置' })
            }
            void loadState(true)
          } finally {
            setDiscovering(false)
          }
        }

        const toggleModel = (id) => {
          setForm(prev => {
            const has = prev.selected.includes(id)
            return { ...prev, selected: has ? prev.selected.filter(item => item !== id) : [...prev.selected, id] }
          })
          setSaveResult(null)
        }

        const addManual = () => {
          const id = manualInput.trim()
          if (!id) return
          setForm(prev => prev.selected.includes(id) ? prev : { ...prev, selected: [...prev.selected, id] })
          setManualInput('')
          setSaveResult(null)
        }

        const visibleModels = useMemo(() => {
          const list = Array.isArray(discovered) ? discovered : []
          const query = search.trim().toLowerCase()
          if (!query) return list
          return list.filter(model =>
            (model.id && model.id.toLowerCase().includes(query))
            || (model.name && model.name.toLowerCase().includes(query))
            || (model.ownedBy && model.ownedBy.toLowerCase().includes(query))
          )
        }, [discovered, search])

        const allVisibleSelected = visibleModels.length > 0 && visibleModels.every(model => form.selected.includes(model.id))

        const toggleAllVisible = () => {
          const ids = visibleModels.map(model => model.id)
          setForm(prev => {
            if (allVisibleSelected) return { ...prev, selected: prev.selected.filter(id => !ids.includes(id)) }
            const next = [...prev.selected]
            for (const id of ids) if (!next.includes(id)) next.push(id)
            return { ...prev, selected: next }
          })
          setSaveResult(null)
        }

        const handleSave = async () => {
          if (saving || discovering) return
          const url = form.baseURL.trim()
          if (!url) { setSaveResult({ ok: false, error: '请填写 Base URL' }); return }
          if (form.selected.length === 0) { setSaveResult({ ok: false, error: '至少选择一个模型（可检测后勾选，或在下方手动添加模型 ID）' }); return }
          if (!form.apiKey.trim() && !keyConfigured) { setSaveResult({ ok: false, error: '请填写 API Key（只写不读，保存后会写入 DSH 凭据存储）' }); return }
          setSaving(true)
          setSaveResult(null)
          try {
            const res = await requestJson('/save', {
              method: 'POST',
              body: {
                displayName: form.displayName.trim(),
                baseURL: url,
                api: form.api,
                apiKey: form.apiKey.trim() || undefined,
                models: form.selected,
              },
              timeoutMs: 30000,
            })
            if (res && res.ok) {
              if (res.state) {
                setServer(res.state)
                const next = formFromConfig(res.state.config || {})
                setForm(next)
                setBaseline(next)
              } else {
                const next = { ...form, apiKey: '' }
                setForm(next)
                setBaseline(next)
              }
              setSaveResult({ ok: true, message: res.message || '已保存并应用' })
              setModelResults({})
              setDiscoverResult(null)
            } else {
              setSaveResult({ ok: false, error: (res && res.error) || '保存失败', errors: Array.isArray(res && res.errors) ? res.errors : [] })
              if (res && res.state) setServer(res.state)
            }
          } finally {
            setSaving(false)
          }
        }

        const resetForm = () => {
          setForm(baseline)
          setSaveResult(null)
          setDiscoverResult(null)
          setDiscovered(null)
          setSearch('')
        }

        const handleTest = async (modelId) => {
          if (testing || !canTest) return
          setTesting(modelId)
          try {
            const res = await requestJson('/test-model', { method: 'POST', body: { model: modelId }, timeoutMs: 70000 })
            const result = res && typeof res === 'object' ? res : { ok: false, error: '测试请求失败' }
            setModelResults(prev => ({ ...prev, [modelId]: result }))
            if (result.ok) {
              const check = { at: Date.now(), latencyMs: typeof result.latencyMs === 'number' ? result.latencyMs : null, count: null, kind: 'model', baseURL: (status.baseURL || config.baseURL || form.baseURL || '').trim() }
              setLastCheck(check)
              writeLastCheck(check)
            }
            void loadState(true)
          } finally {
            setTesting('')
          }
        }

        const header = h('header', { className: 'rs-header' },
          h('div', { className: 'rs-brand' },
            h('div', { className: 'rs-logo' }, h(RelayIcon, { size: 24 })),
            h('div', { style: { minWidth: 0 } },
              h('h1', { className: 'rs-title' }, '中转站'),
              h('p', { className: 'rs-subtitle' }, 'Relay Station · 第三方 API 接入控制台'),
            ),
          ),
          h('div', { className: 'rs-header-actions' },
            h(StatusPill, { tone: statusInfo.tone, label: statusInfo.label }),
            h('button', { type: 'button', className: 'rs-btn rs-btn-ghost rs-btn-icon', onClick: handleRefresh, disabled: refreshing, 'aria-label': '刷新状态', title: '刷新状态' },
              h(Icon, { name: 'refresh', size: 15, className: refreshing ? 'rs-spin' : undefined }),
            ),
            h('button', { type: 'button', className: 'rs-btn', onClick: () => backToConversation(ctx) },
              h(Icon, { name: 'arrowLeft', size: 15 }), '返回对话',
            ),
          ),
        )

        if (loading && !server) {
          return h('div', { className: 'rs-root' },
            h('style', null, STYLES),
            h('div', { className: 'rs-loading' },
              h('div', { className: 'rs-logo' }, h(RelayIcon, { size: 24 })),
              h('div', null, '正在连接中转站控制台…'),
            ),
          )
        }

        if (!server) {
          return h('div', { className: 'rs-root' },
            h('style', null, STYLES),
            h('div', { className: 'rs-shell' },
              header,
              h('div', { className: 'rs-card' },
                h(Banner, { tone: 'err', icon: 'alert' }, loadError || '无法读取插件状态，请确认插件已启用。'),
                h('div', { style: { marginTop: 12 } },
                  h('button', { type: 'button', className: 'rs-btn rs-btn-primary', onClick: handleRefresh, disabled: refreshing },
                    h(Icon, { name: 'refresh', size: 15, className: refreshing ? 'rs-spin' : undefined }), refreshing ? '重试中…' : '重试',
                  ),
                ),
              ),
            ),
          )
        }

        const statusValue = routeReady ? '已注册' : (loading ? '加载中' : '未就绪')
        const statusSub = status.provider || config.provider || 'relay-station'
        const modelsValue = routeReady ? `${savedModels.length} 个` : (form.selected.length ? `${form.selected.length} 个（未保存）` : '0 个')
        const modelsSub = routeReady ? '已注册到模型选择器' : '保存并应用后生效'
        const protocolValue = apiLabel(status.api || form.api)
        const protocolSub = '协议类型'
        const currentBaseURL = (status.baseURL || form.baseURL || '').trim()
        const activeCheck = lastCheck && lastCheck.baseURL && lastCheck.baseURL === currentBaseURL ? lastCheck : null
        const checkValue = activeCheck && typeof activeCheck.latencyMs === 'number' ? `${activeCheck.latencyMs} ms` : '尚未检测'
        const checkSub = activeCheck && activeCheck.at ? `${activeCheck.kind === 'model' ? '模型测试' : '模型发现'} · ${formatTime(new Date(activeCheck.at).toISOString())}` : '点击「检测并获取模型」'

        const connectionCard = h('section', { className: 'rs-card' },
          h('div', { className: 'rs-card-head' },
            h('div', { className: 'rs-card-title-wrap' },
              h('span', { className: 'rs-step' }, '01'),
              h('div', null,
                h('h2', { className: 'rs-card-title' }, '连接设置'),
                h('p', { className: 'rs-card-desc' }, '填写中转站地址与密钥，只保存在这台电脑上'),
              ),
            ),
          ),
          h('div', { className: 'rs-form-grid' },
            h('div', { className: 'rs-field' },
              h('label', { className: 'rs-label', htmlFor: 'rs-display-name' }, '显示名称', h('span', { className: 'rs-label-hint' }, '可选')),
              h('input', {
                id: 'rs-display-name', className: 'rs-input', type: 'text', value: form.displayName,
                placeholder: '第三方中转站', onChange: (event) => onDisplayNameChange(event.target.value), autoComplete: 'off',
              }),
            ),
            h('div', { className: 'rs-field' },
              h('label', { className: 'rs-label', htmlFor: 'rs-api' }, '协议类型'),
              h('select', { id: 'rs-api', className: 'rs-select', value: form.api, onChange: (event) => onApiChange(event.target.value) },
                API_OPTIONS.map(option => h('option', { key: option.value, value: option.value }, option.label)),
              ),
            ),
            h('div', { className: 'rs-field rs-field-full' },
              h('label', { className: 'rs-label', htmlFor: 'rs-base-url' }, 'Base URL', h('span', { className: 'rs-label-hint' }, '通常以 /v1 结尾')),
              h('input', {
                id: 'rs-base-url', className: 'rs-input rs-input-mono', type: 'url', value: form.baseURL,
                placeholder: 'https://api.example.com/v1', onChange: (event) => onBaseURLChange(event.target.value), autoComplete: 'off', spellCheck: false,
              }),
            ),
            h('div', { className: 'rs-field rs-field-full' },
              h('label', { className: 'rs-label', htmlFor: 'rs-api-key' }, 'API Key',
                keyConfigured
                  ? h('span', { className: 'rs-help-lock' }, h(Icon, { name: 'shield', size: 12 }), '已保存 · 留空保持不变')
                  : h('span', { className: 'rs-label-hint' }, '只写不读'),
              ),
              h('div', { className: 'rs-input-wrap' },
                h('input', {
                  id: 'rs-api-key', className: 'rs-input rs-input-mono', type: showKey ? 'text' : 'password', value: form.apiKey,
                  placeholder: keyConfigured ? '已配置，如需更换请填写新的 Key' : 'sk-... 或中转站给你的密钥',
                  onChange: (event) => onKeyChange(event.target.value), autoComplete: 'new-password', spellCheck: false,
                }),
                h('button', {
                  type: 'button', className: 'rs-input-icon-btn', onClick: () => setShowKey(value => !value),
                  'aria-label': showKey ? '隐藏 API Key' : '显示 API Key', title: showKey ? '隐藏' : '显示',
                }, h(Icon, { name: showKey ? 'eyeOff' : 'eye', size: 16 })),
              ),
              h('div', { className: 'rs-help' }, keyConfigured
                ? 'API Key 已写入 DSH 凭据存储，页面不会回显已保存的密钥。'
                : 'API Key 只写不读：保存后写入 DSH 凭据存储，不会以明文留在配置文件或页面中。'),
            ),
          ),
          h('div', { className: 'rs-form-actions' },
            h('button', { type: 'button', className: 'rs-btn rs-btn-primary', onClick: handleDiscover, disabled: discovering || saving },
              discovering ? h(Icon, { name: 'loader', size: 15, className: 'rs-spin' }) : h(Icon, { name: 'sparkles', size: 15 }),
              discovering ? '正在检测…' : '检测并获取模型',
            ),
            h('span', { className: 'rs-help' }, '调用 /models 接口，不消耗 token'),
          ),
          discoverResult
            ? h(Banner, { tone: discoverResult.ok ? 'ok' : 'err', icon: discoverResult.ok ? 'check' : 'alert' },
                discoverResult.ok
                  ? `${discoverResult.message}${typeof discoverResult.latencyMs === 'number' ? ` · 延迟 ${discoverResult.latencyMs} ms` : ''}`
                  : `检测失败：${discoverResult.error}`,
              )
            : null,
        )

        const modelsCard = h('section', { className: 'rs-card' },
          h('div', { className: 'rs-card-head' },
            h('div', { className: 'rs-card-title-wrap' },
              h('span', { className: 'rs-step' }, '02'),
              h('div', null,
                h('h2', { className: 'rs-card-title' }, '选择模型'),
                h('p', { className: 'rs-card-desc' }, '勾选要注册到 DSH 的模型，也可以手动添加模型 ID'),
              ),
            ),
            h('div', { className: 'rs-card-extra' }, h('span', { className: 'rs-badge rs-badge-brand' }, `已选 ${form.selected.length}`)),
          ),
          form.selected.length > 0
            ? h('div', { className: 'rs-chips' }, form.selected.map(id =>
                h('span', { key: id, className: 'rs-chip', title: id },
                  h('span', null, id),
                  h('button', { type: 'button', onClick: () => toggleModel(id), 'aria-label': `移除模型 ${id}` }, h(Icon, { name: 'x', size: 12 })),
                ),
              ))
            : null,
          h('div', { className: 'rs-manual-row' },
            h('input', {
              className: 'rs-input rs-input-mono', type: 'text', value: manualInput,
              placeholder: '手动输入模型 ID，例如 gpt-4o-mini', onChange: (event) => setManualInput(event.target.value),
              onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); addManual() } },
              autoComplete: 'off', spellCheck: false, 'aria-label': '手动添加模型 ID',
            }),
            h('button', { type: 'button', className: 'rs-btn', onClick: addManual, disabled: !manualInput.trim() },
              h(Icon, { name: 'plus', size: 15 }), '添加',
            ),
          ),
          discovered !== null
            ? h('div', null,
                h('div', { className: 'rs-model-toolbar' },
                  h('div', { className: 'rs-search' },
                    h(Icon, { name: 'search', size: 14 }),
                    h('input', {
                      className: 'rs-input', type: 'search', value: search, placeholder: '搜索已发现的模型…',
                      onChange: (event) => setSearch(event.target.value), 'aria-label': '搜索模型',
                    }),
                  ),
                  h('button', { type: 'button', className: 'rs-btn rs-btn-sm', onClick: toggleAllVisible, disabled: visibleModels.length === 0 },
                    allVisibleSelected ? '取消全选' : '全选当前',
                  ),
                ),
                h('div', { className: 'rs-model-list', role: 'group', 'aria-label': '已发现的模型' },
                  visibleModels.length === 0
                    ? h('div', { className: 'rs-empty' }, search.trim() ? '没有匹配的模型，换个关键词试试。' : '上游返回的模型列表为空，可在上方手动添加模型 ID。')
                    : visibleModels.map(model => {
                        const selected = form.selected.includes(model.id)
                        return h('button', {
                          key: model.id, type: 'button', className: `rs-model-row${selected ? ' selected' : ''}`,
                          onClick: () => toggleModel(model.id), 'aria-pressed': selected,
                          title: model.name ? `${model.id} · ${model.name}` : model.id,
                        },
                          h('span', { className: 'rs-checkbox' }, selected ? h(Icon, { name: 'check', size: 11 }) : null),
                          h('span', { className: 'rs-model-id' }, model.id),
                          model.ownedBy ? h('span', { className: 'rs-badge' }, model.ownedBy) : null,
                          model.contextWindow ? h('span', { className: 'rs-badge' }, `${formatCompact(model.contextWindow)} ctx`) : null,
                        )
                      }),
                ),
                h('div', { className: 'rs-help', style: { marginTop: 8 } },
                  `已发现 ${discovered.length} 个模型${search.trim() ? `，当前匹配 ${visibleModels.length} 个` : ''}。勾选后会加入上方的已选列表。`,
                ),
              )
            : h('div', { className: 'rs-empty' },
                h('div', { className: 'rs-empty-title' }, '还没有获取模型列表'),
                '点击上方「检测并获取模型」自动拉取；也可以直接在上方手动输入模型 ID。',
              ),
        )

        const saveBar = h('div', { className: 'rs-savebar' },
          h('div', { className: 'rs-savebar-info' },
            dirty ? h('span', { className: 'rs-dirty-dot' }) : h(Icon, { name: 'shield', size: 13 }),
            dirty ? '有未保存的更改' : '配置已同步',
          ),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('button', { type: 'button', className: 'rs-btn rs-btn-ghost', onClick: resetForm, disabled: !dirty || saving || discovering }, '恢复已保存'),
            h('button', { type: 'button', className: 'rs-btn rs-btn-primary', onClick: handleSave, disabled: saving || discovering },
              saving ? h(Icon, { name: 'loader', size: 15, className: 'rs-spin' }) : h(Icon, { name: 'save', size: 15 }),
              saving ? '保存中…' : '保存并应用',
            ),
          ),
        )

        const saveBanner = saveResult
          ? h(Banner, { tone: saveResult.ok ? 'ok' : 'err', icon: saveResult.ok ? 'check' : 'alert' },
              saveResult.ok
                ? saveResult.message
                : h('div', null,
                    h('div', null, saveResult.error || '保存失败'),
                    Array.isArray(saveResult.errors) && saveResult.errors.length > 1
                      ? h('ul', { style: { margin: '4px 0 0', paddingLeft: 18 } }, saveResult.errors.map((err, index) => h('li', { key: index }, err)))
                      : null,
                  ),
            )
          : null

        const routeModelsCard = h('section', { className: 'rs-card' },
          h('div', { className: 'rs-card-head' },
            h('div', { className: 'rs-card-title-wrap' },
              h('span', { className: 'rs-step' }, '03'),
              h('div', null,
                h('h2', { className: 'rs-card-title' }, '路由模型'),
                h('p', { className: 'rs-card-desc' }, '当前已保存并生效的模型，可逐个发送一条测试消息'),
              ),
            ),
            h('div', { className: 'rs-card-extra' }, h('span', { className: 'rs-badge' }, `${savedModels.length} 个`)),
          ),
          savedModels.length === 0
            ? h('div', { className: 'rs-empty' }, '保存配置后，这里会显示已注册的模型。')
            : savedModels.map(model => {
                const result = modelResults[model.id]
                const isTesting = testing === model.id
                const badges = []
                if (model.contextWindow) badges.push(h('span', { key: 'ctx', className: 'rs-badge' }, `${formatCompact(model.contextWindow)} ctx`))
                if (model.maxTokens) badges.push(h('span', { key: 'out', className: 'rs-badge' }, `${formatCompact(model.maxTokens)} 输出`))
                if (Array.isArray(model.input) && model.input.includes('image')) badges.push(h('span', { key: 'img', className: 'rs-badge rs-badge-brand' }, '图片输入'))
                if (model.name) badges.push(h('span', { key: 'name', className: 'rs-badge' }, model.name))
                return h('div', { key: model.id },
                  h('div', { className: 'rs-route-model' },
                    h('div', { className: 'rs-route-model-main' },
                      h('div', { className: 'rs-route-model-name', title: model.id }, model.id),
                      badges.length ? h('div', { className: 'rs-route-model-meta' }, badges) : null,
                    ),
                    h('button', {
                      type: 'button', className: 'rs-btn rs-btn-sm', onClick: () => handleTest(model.id),
                      disabled: isTesting || testing !== '' || !canTest,
                      title: !canTest ? '请先保存并配置 API Key' : '发送一条最小测试消息',
                    },
                      isTesting ? h(Icon, { name: 'loader', size: 13, className: 'rs-spin' }) : h(Icon, { name: 'play', size: 13 }),
                      isTesting ? '测试中' : '测试',
                    ),
                  ),
                  result
                    ? h('div', { className: `rs-model-result ${result.ok ? 'ok' : 'err'}` },
                        result.ok
                          ? `✓ 连通 · ${result.latencyMs ?? 0} ms${result.reply ? ` · 回复：${result.reply}` : ' · 已连通（模型返回空内容）'}${result.usage ? ` · ${result.usage.inputTokens ?? '?'}→${result.usage.outputTokens ?? '?'} tokens` : ''}`
                          : `✗ 失败：${result.error || '未知错误'}`,
                      )
                    : null,
                )
              }),
          !canTest && savedModels.length > 0
            ? h('div', { className: 'rs-help', style: { marginTop: 10 } },
                !routeReady ? '路由尚未就绪，保存并应用配置后才能测试。' : '尚未配置 API Key，填写并保存后才能测试。',
              )
            : null,
        )

        const routeStatusCard = h('section', { className: 'rs-card' },
          h('div', { className: 'rs-card-head' },
            h('div', { className: 'rs-card-title-wrap' },
              h('span', { className: 'rs-step' }, h(Icon, { name: 'link', size: 13 })),
              h('div', null,
                h('h2', { className: 'rs-card-title' }, '当前路由'),
                h('p', { className: 'rs-card-desc' }, '实时状态 · 自动每 9 秒刷新'),
              ),
            ),
            h(StatusPill, { tone: statusInfo.tone, label: statusInfo.label }),
          ),
          !routeReady
            ? h(Banner, { tone: 'err', icon: 'alert' },
                h('div', null,
                  h('div', null, status.message || '配置尚未就绪'),
                  Array.isArray(status.errors) && status.errors.length > 1
                    ? h('ul', { style: { margin: '4px 0 0', paddingLeft: 18 } }, status.errors.map((err, index) => h('li', { key: index }, err)))
                    : null,
                ),
              )
            : null,
          routeReady && !keyConfigured
            ? h(Banner, { tone: 'warn', icon: 'key' }, '路由已注册，但还没有可用的 API Key。请在上方填写并保存。')
            : null,
          h('div', { className: 'rs-kv', style: { marginTop: routeReady && keyConfigured ? 0 : 12 } },
            h('div', { className: 'rs-kv-row' }, h('span', { className: 'rs-kv-key' }, 'Provider'), h('span', { className: 'rs-kv-val mono' }, status.provider || config.provider || 'relay-station')),
            h('div', { className: 'rs-kv-row' }, h('span', { className: 'rs-kv-key' }, '协议'), h('span', { className: 'rs-kv-val' }, apiLabel(status.api || config.api || form.api))),
            h('div', { className: 'rs-kv-row' }, h('span', { className: 'rs-kv-key' }, 'Base URL'), h('span', { className: 'rs-kv-val mono' }, status.baseURL || config.baseURL || form.baseURL || '未填写')),
            h('div', { className: 'rs-kv-row' }, h('span', { className: 'rs-kv-key' }, '密钥'), h('span', { className: 'rs-kv-val' }, keyConfigured ? `已配置（${keySourceLabel(server.keySource)}）` : '未配置')),
            h('div', { className: 'rs-kv-row' }, h('span', { className: 'rs-kv-key' }, '已启用模型'), h('span', { className: 'rs-kv-val' }, `${savedModels.length} 个`)),
            (status.defaultModel || config.defaultModel)
              ? h('div', { className: 'rs-kv-row' }, h('span', { className: 'rs-kv-key' }, '默认模型'), h('span', { className: 'rs-kv-val mono' }, status.defaultModel || config.defaultModel))
              : null,
          ),
          routeReady && keyConfigured && status.message
            ? h('div', { className: 'rs-help', style: { marginTop: 12 } }, status.message)
            : null,
        )

        const activityCard = h('section', { className: 'rs-card' },
          h('div', { className: 'rs-card-head' },
            h('div', { className: 'rs-card-title-wrap' },
              h('span', { className: 'rs-step' }, h(Icon, { name: 'activity', size: 13 })),
              h('div', null,
                h('h2', { className: 'rs-card-title' }, '最近活动'),
                h('p', { className: 'rs-card-desc' }, '连接检测、保存与测试记录'),
              ),
            ),
            h('span', { className: 'rs-badge' }, `${events.length} 条`),
          ),
          events.length === 0
            ? h('div', { className: 'rs-empty' }, '暂无活动记录')
            : h('div', { className: 'rs-timeline' }, events.slice().reverse().slice(0, 20).map((event, index) =>
                h('div', { key: `${event.time}-${index}`, className: 'rs-event' },
                  h('span', { className: `rs-event-dot ${event.level || 'info'}` }),
                  h('div', { className: 'rs-event-body' },
                    h('div', { className: 'rs-event-msg' }, event.message),
                    h('div', { className: 'rs-event-time' }, formatTime(event.time)),
                  ),
                ),
              )),
        )

        const guideCard = h('section', { className: 'rs-card' },
          h('div', { className: 'rs-card-head' },
            h('div', { className: 'rs-card-title-wrap' },
              h('span', { className: 'rs-step' }, h(Icon, { name: 'sparkles', size: 13 })),
              h('div', null,
                h('h2', { className: 'rs-card-title' }, '使用提示'),
                h('p', { className: 'rs-card-desc' }, '三步开始使用中转站模型'),
              ),
            ),
          ),
          h('div', { className: 'rs-guide-step' }, h('span', { className: 'rs-guide-num' }, '1'), h('div', { className: 'rs-guide-text' }, '填写 Base URL 和 API Key，点击', h('strong', null, '「检测并获取模型」'), '。')),
          h('div', { className: 'rs-guide-step' }, h('span', { className: 'rs-guide-num' }, '2'), h('div', { className: 'rs-guide-text' }, '勾选需要的模型，点击', h('strong', null, '「保存并应用」'), '；配置热生效，无需重启 DSH。')),
          h('div', { className: 'rs-guide-step' }, h('span', { className: 'rs-guide-num' }, '3'), h('div', { className: 'rs-guide-text' }, '点击', h('strong', null, '「返回对话」'), '，在输入框的模型选择器里选择 ', h('strong', null, status.displayName || form.displayName || '第三方中转站'), ' 下的模型。')),
          h('button', { type: 'button', className: 'rs-btn rs-btn-primary', style: { marginTop: 8, width: '100%' }, onClick: () => backToConversation(ctx) },
            h(Icon, { name: 'arrowLeft', size: 15 }), '返回对话',
          ),
        )

        return h('div', { className: 'rs-root' },
          h('style', null, STYLES),
          h('div', { className: 'rs-shell' },
            header,
            h('div', { className: 'rs-metrics' },
              h(MetricCard, { icon: 'server', label: '路由状态', value: statusValue, sub: statusSub, tone: statusInfo.tone }),
              h(MetricCard, { icon: 'link', label: '协议', value: protocolValue, sub: protocolSub, tone: 'idle' }),
              h(MetricCard, { icon: 'sparkles', label: '已启用模型', value: modelsValue, sub: modelsSub, tone: routeReady ? 'ok' : 'idle' }),
              h(MetricCard, { icon: 'activity', label: '最近检测', value: checkValue, sub: checkSub, tone: activeCheck ? 'ok' : 'idle' }),
            ),
            h('div', { className: 'rs-grid' },
              h('div', { className: 'rs-col' },
                connectionCard,
                modelsCard,
                saveBar,
                saveBanner,
                routeModelsCard,
              ),
              h('div', { className: 'rs-col' },
                routeStatusCard,
                activityCard,
                guideCard,
              ),
            ),
            h('div', { className: 'rs-footer' },
              `${meta.name || '@local/dsh-relay-station'} v${meta.version || '1.1.0'} · 配置热生效 · API Key 仅保存在本机`,
            ),
          ),
        )
      }

      return {
        inject: ['slots'],
        apply(ctx) {
          // 侧栏入口：组件本身就是图标本体，接收 { size, active }
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist', id: PANEL_ID, order: 65, label: '中转站',
          }, RelayIcon))
          // 面板本体：key 与入口 id 一致
          function Panel() {
            return h(RelayPanel, { ctx })
          }
          ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main', key: PANEL_ID,
          }, Panel))
        },
      }
    },
  })
})()
