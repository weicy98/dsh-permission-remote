const PLUGIN_ID = 'dsh-permission-remote'

const CSS = `
/* The main-panel wrapper: the centre column is the whole panel, so the scroll
   box and the desktop title-bar clearance belong here, not to the settings
   card the page was written as. */
.dsh-ssh-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: auto;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  padding: calc(24px + var(--dsh-frame-top-clearance, 0px)) 28px 32px max(28px, var(--dsh-frame-leading-clearance, 0px));
}
.dsh-ssh-panel-inner {
  width: 100%;
  max-width: 960px;
  min-width: 0;
  margin: 0 auto;
}
/* In the panel the page is the only thing on screen, so it may use the full
   inner width; the settings shell keeps its narrower card. */
.dsh-ssh-panel .dsh-ssh-page {
  max-width: none;
}
.dsh-ssh-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 720px;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
}
.dsh-ssh-title {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
  line-height: 24px;
}
.dsh-ssh-intro,
.dsh-ssh-note {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 14px;
  line-height: 22px;
}
.dsh-ssh-status {
  margin: 0;
  color: var(--dsw-alias-state-success-primary);
  font-size: 12px;
  line-height: 18px;
}
.dsh-ssh-status[data-tone="warn"] {
  color: var(--dsw-alias-state-warn-label);
}
.dsh-ssh-card,
.dsh-ssh-host {
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  background: var(--dsw-alias-settings-card-fill);
  border-radius: var(--dsw-radius-xl);
  padding: 14px 16px;
}
.dsh-ssh-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dsh-ssh-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.dsh-ssh-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
}
.dsh-ssh-legend {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
}
.dsh-ssh-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.dsh-ssh-input,
.dsh-ssh-select {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  margin: 0;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
}
.dsh-ssh-input:focus,
.dsh-ssh-select:focus {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-ssh-host[data-editing="true"] {
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-ssh-card[data-editing="true"] {
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-ssh-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.dsh-ssh-registry {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}
.dsh-ssh-registry > .dsh-ssh-field {
  flex: 1 1 240px;
}
.dsh-ssh-registry > .dsh-ssh-note {
  flex-basis: 100%;
}
/* Inline action inside a meta line: reads as a link, not a card button. */
.dsh-ssh-link {
  appearance: none;
  border: 0;
  background: transparent;
  padding: 0;
  margin-left: 8px;
  color: var(--dsw-alias-brand-primary);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}
.dsh-ssh-link:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}
.dsh-ssh-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.dsh-ssh-tab {
  appearance: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  padding: 6px 10px;
  /* A transparent underline reserves the space so switching tabs does not
     shift the text, and the negative margin lets the active line sit exactly
     on the container rule instead of floating above it. */
  border: 0;
  border-bottom: 2px solid transparent; /* after border:0, so it survives */
  border-radius: 0;
  margin-bottom: -1px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.dsh-ssh-tab:hover:not([data-active]) {
  color: var(--dsw-alias-label-primary);
}
/* An underline only. A filled pill read as a heavy control sitting on a page
   that is otherwise flat, and the theme's layer backgrounds are all one white
   in its light variant so a fill could not carry the state anyway. */
.dsh-ssh-tab[data-active] {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  border-bottom-color: var(--dsw-alias-brand-primary);
}
.dsh-ssh-danger {
  color: var(--dsw-alias-state-warn-label);
  border-color: var(--dsw-alias-state-warn-label);
}
.dsh-ssh-danger-note {
  color: var(--dsw-alias-state-warn-label);
}
/* The paths a merge would leave alone: monospace and wrappable so a long name
   stays readable beside the strategy buttons. */
.dsh-ssh-conflict-list {
  margin: 2px 0;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 12px;
  line-height: 18px;
  word-break: break-all;
}

/*
 * Per-workspace mount state.
 *
 * This was rendered with dsh-ssh-conflict-list, which is monospace and meant
 * for path-conflict previews: the rows read as code and the whole block sat on
 * the same flex row as its two buttons, so one workspace wrapped next to them.
 * It is a small status table: a fixed-width state badge, then the name, then an
 * optional reason that is allowed to wrap.
 */
/*
 * Mount health, shown on the workspace rows inside each host card.
 *
 * It used to be a second list at the bottom of the settings tab, repeating every
 * workspace the host card already lists. The state belongs on that row, and the
 * badge is duplicated as a small dot beside the title so the eye finds a failing
 * workspace without reading the right-hand column.
 */
.dsh-ssh-mount-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 10px;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.22));
  border-radius: var(--dsw-radius-md, 6px);
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.04));
}
.dsh-ssh-mount-bar-summary {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-ssh-mount-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-right: 6px;
  border-radius: 50%;
  vertical-align: baseline;
  background: var(--dsw-alias-label-tertiary, rgba(128, 128, 128, 0.9));
}
.dsh-ssh-mount-dot[data-state='mounted'] {
  background: var(--dsw-alias-state-success-primary, #15803d);
}
.dsh-ssh-mount-dot[data-state='failed'] {
  /* The theme defines no error token; warn is the closest one it has. */
  background: var(--dsw-alias-state-warn-label, #b45309);
}
.dsh-ssh-mount-badge {
  flex: none;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.dsh-ssh-mount-badge[data-state='mounted'] {
  color: var(--dsw-alias-state-success-primary, #15803d);
}
.dsh-ssh-mount-badge[data-state='failed'] {
  color: var(--dsw-alias-state-warn-label, #b45309);
}
/* The reason is a third line under the path: one line, ellipsised, full text on
   hover. Wrapping it made a failing row three times as tall. */
.dsh-ssh-workspace-mount-reason {
  display: block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-state-warn-label, #b45309);
}
.dsh-ssh-conflict-list {
  margin: 2px 0;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 12px;
  line-height: 18px;
  word-break: break-all;
}

/* Title and its action read as one group on the left rather than the button
   floating at the far edge of a wide settings page. */
/* The add button only exists on the hosts tab, and it is taller than the title
   alone; a fixed row height keeps the content below from shifting when the tab
   changes. */
.dsh-ssh-header {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  min-height: 28px;
}
/* The way back sits at the far end, away from Add host, so the header keeps
   its grouping and the button is not one mis-click from adding a host. */
.dsh-ssh-close-panel {
  margin-left: auto;
}
/* The add/edit form is a modal so it never sits between the host list and the
   page bottom. The backdrop pseudo-element dims the list without unmounting it. */
.dsh-ssh-dialog {
  margin: auto;
  padding: 0;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  max-width: min(560px, calc(100vw - 32px));
  max-height: calc(100vh - 64px);
  overflow-y: auto;
  box-shadow: 0 24px 64px rgb(0 0 0 / 32%);
}
.dsh-ssh-dialog::backdrop {
  background: rgb(0 0 0 / 32%);
}
.dsh-ssh-dialog > .dsh-ssh-card {
  border: 0;
  border-radius: 0;
  background: transparent;
}
.dsh-ssh-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.dsh-ssh-close {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 20px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: var(--dsw-radius-sm);
  cursor: pointer;
}
.dsh-ssh-close:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dsh-ssh-close:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}
.dsh-ssh-hosts {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-ssh-host {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
/* The row holding the open picker: a brand edge ties the card to its host, so
   scrolling a long list cannot make it look attached to a neighbour. */
.dsh-ssh-host[data-browsing="true"] {
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-ssh-host-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.dsh-ssh-host-identity {
  min-width: 0;
}
.dsh-ssh-banner {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 42ch;
}
.dsh-ssh-status-row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}
/* Sits directly under the host row it belongs to, so the offer stays visible
   while the operator works on that host instead of at the page bottom. */
.dsh-ssh-trust {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-lg);
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  background: var(--dsw-alias-bg-layer-2);
}
.dsh-ssh-fingerprint {
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 12px;
  word-break: break-all;
  padding: 2px 6px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-3);
}
.dsh-ssh-workspaces {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.dsh-ssh-workspaces-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.dsh-ssh-disclosure {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 2px 4px 2px 0;
  border: none;
  border-radius: var(--dsw-radius-sm, 4px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  cursor: pointer;
}
.dsh-ssh-disclosure:hover {
  color: var(--dsw-alias-label-primary);
}
.dsh-ssh-chevron {
  display: inline-block;
  color: var(--dsw-alias-label-tertiary);
  transition: transform 0.15s var(--ds-ease-in-out, ease);
}
.dsh-ssh-chevron[data-open="true"] {
  transform: rotate(90deg);
}
.dsh-ssh-count {
  min-width: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  text-align: center;
}
/* In a tab the count is a quiet hint, not a pill; the filled variant was the
   heaviest thing in an otherwise flat tab row. */
.dsh-ssh-tab .dsh-ssh-count {
  min-width: 0;
  padding: 0;
  background: transparent;
  line-height: inherit;
}
.dsh-ssh-workspace-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-ssh-workspace {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  padding: 6px 8px;
  border-radius: var(--dsw-radius-md);
}
.dsh-ssh-workspace:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-ssh-workspace-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.dsh-ssh-workspace-title,
.dsh-ssh-workspace-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-ssh-workspace-title {
  font-size: 13px;
  line-height: 20px;
}
.dsh-ssh-workspace-path {
  color: var(--dsw-alias-label-tertiary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 11px;
  line-height: 16px;
}
.dsh-ssh-workspace-meta {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
}
.dsh-ssh-workspaces-empty {
  padding: 2px 2px 4px;
}
.dsh-ssh-toggle {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
  line-height: 20px;
}
.dsh-ssh-toggle input {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--dsw-alias-brand-primary);
}
.dsh-ssh-toggle .dsh-ssh-note {
  flex-basis: 100%;
  padding-left: 22px;
}
.dsh-ssh-deleted {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dsh-ssh-host-name {
  min-width: 0;
  font-size: 14px;
  line-height: 22px;
}
.dsh-ssh-host-meta {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.dsh-ssh-row-actions,
.dsh-ssh-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.dsh-ssh-button {
  height: 28px;
  margin: 0;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.dsh-ssh-button:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-ssh-button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.dsh-ssh-button[data-primary="true"] {
  border-color: transparent;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary-inverted, #fff);
}
.dsh-ssh-section-title {
  margin: 4px 0 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 22px;
}
/*
 * One titled group in the settings tab.
 *
 * The tab had grown to five unrelated blocks in a row with no headings, so
 * "which field belongs to what" was unreadable. Each group owns a heading and
 * a hairline above it; the first group has no rule.
 */
.dsh-ssh-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.22));
}
.dsh-ssh-group:first-child {
  padding-top: 0;
  border-top: 0;
}
.dsh-ssh-group > .dsh-ssh-group-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.dsh-ssh-group > .dsh-ssh-group-hint {
  margin: -4px 0 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, rgba(128, 128, 128, 0.9));
}
.dsh-ssh-manual {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dsh-ssh-command {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.dsh-ssh-command-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.dsh-ssh-command code {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 12px;
  line-height: 18px;
}
.dsh-ssh-log {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
}
.dsh-ssh-dirs {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 280px;
  overflow-y: auto;
}
/* The picker renders inside the host card, so it is a sunken section of that
   card rather than a second card: a nested card border read as an unrelated
   panel, and its own padding pushed the listing down. */
.dsh-ssh-browser {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
  padding: 12px;
}
.dsh-ssh-browser-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.dsh-ssh-browser-heading {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.dsh-ssh-browser-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-ssh-browser-host {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-ssh-browser-filter {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dsh-ssh-search {
  /* The shared input rule is width: 100%, which in this flex row would push the
     match count out of view; the filter row sizes the box instead. */
  width: auto;
  flex: 1 1 auto;
  min-width: 0;
  height: 28px;
  font-size: 12px;
}
/* The count and the hint share the end of the row: the count answers "how many
   match" while typing, the hint says where Tab and "/" go while the box is
   empty. One slot, sized by its content, so the box never jumps. */
.dsh-ssh-filter-count {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}
/* Where Tab and "/" go, said while the box is empty. It is also the box's
   aria-describedby target, so the same sentence reaches a screen reader. */
.dsh-ssh-filter-hint {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 18px;
}
/* The segment the rows below would add to. It says where the suggestions come
   from in the operator's own spelling, which the breadcrumb cannot: the box may
   read ~/src while the breadcrumb shows the resolved /home/me/src. */
.dsh-ssh-complete {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 18px;
}
.dsh-ssh-complete-label {
  flex: none;
  white-space: nowrap;
}
.dsh-ssh-complete-base,
.dsh-ssh-complete-needle {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 12px;
}
/* The part still being typed is the emphasised one: it is what the next row
   adds to, and it matches the highlight inside the row names. */
.dsh-ssh-complete-needle {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
/* A failed listing belongs under the box that asked for it, not at page top. */
.dsh-ssh-browser-error {
  margin: 0;
  color: var(--dsw-alias-state-warn-label);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
/* Inline create row: it sits between the filter and the listing so the names
   already on screen stay visible while the operator picks one that is free. */
.dsh-ssh-newfolder {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dsh-ssh-newfolder-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 28px;
  font-size: 12px;
}
.dsh-ssh-breadcrumb {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  padding: 6px 10px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12px;
  line-height: 18px;
}
.dsh-ssh-crumb-part {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.dsh-ssh-crumb {
  margin: 0;
  padding: 2px 4px;
  border: none;
  border-radius: var(--dsw-radius-sm, 4px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}
.dsh-ssh-crumb:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dsh-ssh-crumb:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}
.dsh-ssh-crumb-sep {
  color: var(--dsw-alias-label-tertiary);
}
.dsh-ssh-dir {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 28px;
  margin: 0;
  padding: 0 8px;
  border: none;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
.dsh-ssh-dir:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
/* Keyboard highlight: an outline keeps it distinct from a hovered row, and it
   still applies while a listing loads and the rows are :disabled. */
.dsh-ssh-dir[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  outline: 1px solid var(--dsw-alias-brand-primary);
  outline-offset: -1px;
}
.dsh-ssh-dir:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}
/* A loading listing still shows which row Enter would open, so the outline
   must not be dimmed away with the rest of the disabled row. */
.dsh-ssh-dir[data-active="true"]:disabled {
  opacity: 1;
}
.dsh-ssh-dir-icon {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-ssh-dir-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* While a query is typed, the match is what the row contributes to the box and
   the rest is context, so only the match keeps the row's normal weight. */
.dsh-ssh-dir-match {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.dsh-ssh-dir-rest {
  color: var(--dsw-alias-label-secondary);
}
.dsh-ssh-empty {
  padding: 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
/*
 * A host row's non-default settings. They are named only when they differ from
 * the defaults, so the one host that runs remote calls without approval is not
 * hidden among nine that say "Ask each time". Clicking opens the edit dialog,
 * where both settings live with their explanations.
 */
.dsh-ssh-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
}
.dsh-ssh-badge,
.dsh-ssh-badge-action {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.dsh-ssh-badge[data-tone="warn"] {
  border-color: var(--dsw-alias-state-warn-label);
  color: var(--dsw-alias-state-warn-label);
}
.dsh-ssh-badge:disabled,
.dsh-ssh-badge-action:disabled {
  cursor: default;
  opacity: 0.6;
}
.dsh-ssh-badge-action {
  border-style: dashed;
  color: var(--dsw-alias-label-tertiary);
}
`

export function installStyles(): void {
  if (typeof document === 'undefined') return
  if (document.querySelector(`style[data-plugin="${PLUGIN_ID}"]`)) return
  const tag = document.createElement('style')
  tag.dataset.plugin = PLUGIN_ID
  tag.textContent = CSS
  document.head.appendChild(tag)
}
