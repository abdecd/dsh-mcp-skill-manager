window.__ModuleLoader__.load({
	id: "dsh-mcp-skill-manager",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_dom = require("react-dom");
		let react_jsx_runtime = require("react/jsx-runtime");
		//#region src/shared.ts
		/**
		* Sort items so that enabled items appear first, while preserving relative order (stable sort).
		*/
		function sortByEnabled(items) {
			const enabled = [];
			const disabled = [];
			for (const item of items) if (item.enabled) enabled.push(item);
			else disabled.push(item);
			return [...enabled, ...disabled];
		}
		const exposures = [
			"direct",
			"deferred",
			"codemode"
		];
		//#endregion
		//#region \0dsh-css:/run/media/user1/d/code/js/dsh-mcp-skill-manager/src/client/McpSkillManager.module.css.mjs
		const css = "._3hZ0nq_popoverMenu{background:var(--dsw-alias-bg-layer-2,#2c2c2e);width:340px;max-width:min(380px,92vw);height:min(460px,72vh);max-height:min(460px,72vh);color:var(--dsw-alias-label-primary,#e2e8f0);border:1px solid var(--dsw-alias-border-l1,#ffffff1f);box-shadow:var(--dsw-elevation-prominent,0 16px 36px #00000080);z-index:1100;box-sizing:border-box;border-radius:14px;flex-direction:column;min-height:300px;animation:.12s cubic-bezier(.16,1,.3,1) _3hZ0nq_popoverFadeIn;display:flex;position:absolute;bottom:calc(100% + 8px);right:0;overflow:hidden}@media (width<=600px){._3hZ0nq_popoverMenu{width:min(340px,100vw - 24px);max-width:calc(100vw - 24px);height:min(460px,100dvh - 24px);min-height:min(300px,100dvh - 24px);max-height:min(460px,100dvh - 24px)}}@keyframes _3hZ0nq_popoverFadeIn{0%{opacity:0;transform:translateY(6px)scale(.98)}to{opacity:1;transform:translateY(0)scale(1)}}._3hZ0nq_header{border-bottom:1px solid var(--dsw-alias-border-l2,#ffffff14);background:0 0;flex:none;justify-content:space-between;align-items:center;padding:8px 12px 6px;display:flex}._3hZ0nq_titleArea{align-items:center;gap:6px;display:flex}._3hZ0nq_title{color:var(--dsw-alias-label-primary,inherit);margin:0;font-size:13px;font-weight:600}._3hZ0nq_headerActions{align-items:center;gap:2px;display:flex}._3hZ0nq_iconBtn{color:var(--dsw-alias-label-secondary,#94a3b8);cursor:pointer;background:0 0;border:none;border-radius:5px;justify-content:center;align-items:center;width:22px;height:22px;padding:0;transition:all .12s;display:flex}._3hZ0nq_iconBtn:hover{background:var(--dsw-alias-interactive-bg-hover,#ffffff14);color:var(--dsw-alias-label-primary,inherit)}._3hZ0nq_filterBar{border-bottom:1px solid var(--dsw-alias-border-l2,#ffffff0f);flex-direction:column;flex:none;gap:6px;padding:6px 10px;display:flex}._3hZ0nq_searchInput{box-sizing:border-box;background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-interactive-bg-hover,#ffffff0d));border:1px solid var(--dsw-alias-border-l2,#ffffff1a);width:100%;color:var(--dsw-alias-label-primary,inherit);border-radius:6px;outline:none;padding:4px 8px;font-size:11.5px;transition:border-color .15s}._3hZ0nq_searchInput:focus{border-color:var(--dsw-alias-state-business-primary,#3b82f6)}._3hZ0nq_searchInput::placeholder{color:var(--dsw-alias-label-tertiary,#64748b)}._3hZ0nq_tabs{background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-interactive-bg-hover,#ffffff0d));border-radius:5px;gap:2px;padding:2px;display:flex}._3hZ0nq_tabBtn{color:var(--dsw-alias-label-secondary,#94a3b8);cursor:pointer;text-align:center;background:0 0;border:none;border-radius:4px;flex:auto;padding:2px 4px;font-size:10.5px;font-weight:500;transition:all .12s}._3hZ0nq_tabBtn:hover{color:var(--dsw-alias-label-primary,inherit)}._3hZ0nq_tabBtnActive{background:var(--dsw-alias-interactive-bg-hover-solid,#ffffff24);font-weight:600;color:var(--dsw-alias-label-primary,inherit)!important}._3hZ0nq_listContainer{flex-direction:column;flex:1;min-height:0;padding:4px 6px 8px;display:flex;overflow-y:auto}._3hZ0nq_listContainer::-webkit-scrollbar{width:4px}._3hZ0nq_listContainer::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2,#ffffff26);border-radius:999px}._3hZ0nq_listContainer::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-scrollbar-hover-l2,#ffffff40)}._3hZ0nq_cardList{flex-direction:column;gap:2px;display:flex}._3hZ0nq_itemCard{box-sizing:border-box;cursor:pointer;user-select:none;background:0 0;border:1px solid #0000;border-radius:6px;justify-content:space-between;align-items:center;gap:8px;width:100%;padding:6px 8px;transition:all .12s;display:flex}._3hZ0nq_itemCard:hover{background:var(--dsw-alias-interactive-bg-hover,#ffffff0d);border-color:var(--dsw-alias-border-l2,#ffffff0f)}._3hZ0nq_itemCardDisabled{opacity:.65}._3hZ0nq_itemCardDisabled:hover{opacity:.85}._3hZ0nq_itemInfo{flex-direction:column;flex:1;justify-content:center;gap:2px;min-width:0;display:flex}._3hZ0nq_itemTitleRow{align-items:center;gap:5px;display:flex}._3hZ0nq_itemName{color:var(--dsw-alias-label-primary,inherit);text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:500;overflow:hidden}._3hZ0nq_itemBadge{border-radius:4px;flex:none;padding:0 5px;font-size:9.5px;font-weight:500;line-height:15px}._3hZ0nq_badgeSkill{color:#10b981;background:#10b98124;border:1px solid #10b98147}._3hZ0nq_badgeMcp{color:#f59e0b;background:#f59e0b24;border:1px solid #f59e0b47}._3hZ0nq_badgeProject{color:#60a5fa;background:#3b82f624;border:1px solid #3b82f647}._3hZ0nq_badgeGlobal{color:#c084fc;background:#a855f724;border:1px solid #a855f747}._3hZ0nq_itemDesc{color:var(--dsw-alias-label-secondary,#94a3b8);text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:15px;overflow:hidden}._3hZ0nq_itemAction{flex:none;justify-content:center;align-self:center;align-items:center;padding-left:4px;display:flex}._3hZ0nq_switchTrack{background:var(--dsw-alias-border-l3,#8c8c8c4d);border:1px solid var(--dsw-alias-border-l2,#8c8c8c66);cursor:pointer;box-sizing:border-box;border-radius:999px;flex:none;align-items:center;width:32px;height:18px;padding:0 2px;transition:all .2s cubic-bezier(.16,1,.3,1);display:flex;position:relative}._3hZ0nq_switchTrackChecked{background:var(--dsw-alias-state-business-primary,#3b82f6);border-color:var(--dsw-alias-state-business-primary,#3b82f6)}._3hZ0nq_switchTrackDisabled{cursor:not-allowed;opacity:.5}._3hZ0nq_switchThumb{background:#fff;border-radius:50%;flex:none;width:12px;height:12px;transition:transform .2s cubic-bezier(.16,1,.3,1);transform:translate(0);box-shadow:0 1px 3px #0000004d}._3hZ0nq_switchThumbChecked{transform:translate(14px)}._3hZ0nq_loadingSpinner{border:1.5px solid #ffffff4d;border-top-color:#fff;border-radius:50%;width:8px;height:8px;animation:.6s linear infinite _3hZ0nq_spin}@keyframes _3hZ0nq_spin{to{transform:rotate(360deg)}}._3hZ0nq_emptyState{text-align:center;color:var(--dsw-alias-label-tertiary,#64748b);padding:16px 10px;font-size:12px}._3hZ0nq_badgeBuiltin{background:var(--dsw-alias-interactive-bg-hover,#8882);color:var(--dsw-alias-label-secondary,#94a3b8)}._3hZ0nq_modes{background:var(--dsw-alias-interactive-bg-hover,#8881);border-radius:7px;flex:none;gap:1px;padding:2px;display:flex}._3hZ0nq_modes button{width:24px;height:24px;color:var(--dsw-alias-label-secondary,#94a3b8);cursor:pointer;background:0 0;border:0;border-radius:5px;place-items:center;padding:0;display:grid}._3hZ0nq_modes button[aria-pressed=true]{color:var(--dsw-alias-state-business-primary,#60a5fa);background:var(--dsw-alias-interactive-bg-hover-solid,#8883)}._3hZ0nq_modes button:disabled{cursor:default;opacity:.5}";
		const tagId = "dsh-mcp-skill-manager/McpSkillManager.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-mcp-skill-manager";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		var McpSkillManager_module_css_default = {
			"popoverFadeIn": "_3hZ0nq_popoverFadeIn",
			"tabs": "_3hZ0nq_tabs",
			"itemAction": "_3hZ0nq_itemAction",
			"title": "_3hZ0nq_title",
			"itemTitleRow": "_3hZ0nq_itemTitleRow",
			"tabBtnActive": "_3hZ0nq_tabBtnActive",
			"switchTrack": "_3hZ0nq_switchTrack",
			"switchThumbChecked": "_3hZ0nq_switchThumbChecked",
			"cardList": "_3hZ0nq_cardList",
			"header": "_3hZ0nq_header",
			"switchThumb": "_3hZ0nq_switchThumb",
			"badgeBuiltin": "_3hZ0nq_badgeBuiltin",
			"itemBadge": "_3hZ0nq_itemBadge",
			"titleArea": "_3hZ0nq_titleArea",
			"listContainer": "_3hZ0nq_listContainer",
			"itemInfo": "_3hZ0nq_itemInfo",
			"loadingSpinner": "_3hZ0nq_loadingSpinner",
			"searchInput": "_3hZ0nq_searchInput",
			"spin": "_3hZ0nq_spin",
			"popoverMenu": "_3hZ0nq_popoverMenu",
			"emptyState": "_3hZ0nq_emptyState",
			"modes": "_3hZ0nq_modes",
			"headerActions": "_3hZ0nq_headerActions",
			"switchTrackChecked": "_3hZ0nq_switchTrackChecked",
			"itemDesc": "_3hZ0nq_itemDesc",
			"badgeGlobal": "_3hZ0nq_badgeGlobal",
			"badgeSkill": "_3hZ0nq_badgeSkill",
			"itemCard": "_3hZ0nq_itemCard",
			"filterBar": "_3hZ0nq_filterBar",
			"switchTrackDisabled": "_3hZ0nq_switchTrackDisabled",
			"tabBtn": "_3hZ0nq_tabBtn",
			"badgeProject": "_3hZ0nq_badgeProject",
			"itemName": "_3hZ0nq_itemName",
			"itemCardDisabled": "_3hZ0nq_itemCardDisabled",
			"iconBtn": "_3hZ0nq_iconBtn",
			"badgeMcp": "_3hZ0nq_badgeMcp"
		};
		//#endregion
		//#region src/client/Switch.tsx
		function Switch({ checked, onChange, disabled = false, loading = false, ariaLabel }) {
			const handleClick = (e) => {
				e.stopPropagation();
				if (disabled || loading) return;
				onChange(!checked);
			};
			const handleKeyDown = (e) => {
				if (disabled || loading) return;
				if (e.key === " " || e.key === "Enter") {
					e.preventDefault();
					e.stopPropagation();
					onChange(!checked);
				}
			};
			const trackClass = [
				McpSkillManager_module_css_default.switchTrack,
				checked ? McpSkillManager_module_css_default.switchTrackChecked : "",
				disabled || loading ? McpSkillManager_module_css_default.switchTrackDisabled : ""
			].filter(Boolean).join(" ");
			const thumbClass = [McpSkillManager_module_css_default.switchThumb, checked ? McpSkillManager_module_css_default.switchThumbChecked : ""].filter(Boolean).join(" ");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				role: "switch",
				"aria-checked": checked,
				"aria-label": ariaLabel,
				tabIndex: disabled || loading ? -1 : 0,
				className: trackClass,
				onClick: handleClick,
				onKeyDown: handleKeyDown,
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: thumbClass,
					children: loading && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: {
							width: "100%",
							height: "100%",
							display: "flex",
							alignItems: "center",
							justifyContent: "center"
						},
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { className: McpSkillManager_module_css_default.loadingSpinner })
					})
				})
			});
		}
		//#endregion
		//#region src/client/McpSkillPopover.tsx
		const tabs = {
			all: "全部",
			skill: "Skills",
			mcp: "MCP",
			builtin: "内置工具"
		};
		const modeLabels = {
			direct: "直接调用",
			deferred: "按需加载",
			codemode: "Code Mode"
		};
		const modePaths = {
			direct: "M13 2 4 14h7l-1 8 10-13h-8z",
			deferred: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M12 6v6l4 2",
			codemode: "m7 7-5 5 5 5m10-10 5 5-5 5m-4-13-2 16"
		};
		const VIEWPORT_MARGIN = 12;
		const POPOVER_GAP = 8;
		function clamp(value, min, max) {
			return Math.min(Math.max(value, min), max);
		}
		function McpSkillPopover({ rpc, sessionId, onClose, anchorRef, popoverRef, portal = false }) {
			const [data, setData] = (0, react.useState)(null);
			const [loading, setLoading] = (0, react.useState)(true);
			const [error, setError] = (0, react.useState)(null);
			const [searchQuery, setSearchQuery] = (0, react.useState)("");
			const [activeTab, setActiveTab] = (0, react.useState)("all");
			const busy = (0, react.useRef)(false);
			const listRef = (0, react.useRef)(null);
			const searchRef = (0, react.useRef)(null);
			async function update(endpoint, payload) {
				if (busy.current) return;
				busy.current = true;
				setLoading(true);
				setError(null);
				try {
					if (!rpc) throw new Error("RPC 服务不可用");
					if (endpoint) {
						const result = await rpc.call("/mcp-skill-manager", endpoint, {
							...payload,
							sessionId
						});
						if (!result?.ok) throw new Error(result?.error?.message ?? "无法更新扩展");
					}
					const result = await rpc.call("/mcp-skill-manager", "list", { sessionId });
					if (!result?.ok) throw new Error(result?.error?.message ?? "无法读取扩展");
					setData(result.value);
				} catch (err) {
					setError(err instanceof Error ? err.message : String(err));
				} finally {
					busy.current = false;
					setLoading(false);
				}
			}
			(0, react.useEffect)(() => {
				update();
				searchRef.current?.focus();
			}, [sessionId]);
			(0, react.useLayoutEffect)(() => {
				if (listRef.current) listRef.current.scrollTop = 0;
			}, [activeTab, searchQuery]);
			const menuRef = (0, react.useRef)(null);
			const [portalPosition, setPortalPosition] = (0, react.useState)(null);
			(0, react.useLayoutEffect)(() => {
				if (!portal) {
					setPortalPosition(null);
					return;
				}
				const updatePosition = () => {
					const anchor = anchorRef?.current?.getBoundingClientRect();
					const menu = menuRef.current;
					if (!anchor || !menu) return;
					const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
					const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
					const menuWidth = menu.offsetWidth || 340;
					const computedMinHeight = Number.parseFloat(window.getComputedStyle(menu).minHeight) || 0;
					const minLeft = VIEWPORT_MARGIN;
					const maxLeft = Math.max(minLeft, viewportWidth - menuWidth - VIEWPORT_MARGIN);
					const left = clamp(anchor.right - menuWidth, minLeft, maxLeft);
					const spaceAbove = Math.max(0, anchor.top - POPOVER_GAP - VIEWPORT_MARGIN);
					const spaceBelow = Math.max(0, viewportHeight - anchor.bottom - POPOVER_GAP - VIEWPORT_MARGIN);
					const openAbove = spaceAbove >= spaceBelow;
					const maxHeight = Math.max(100, Math.min(460, openAbove ? spaceAbove : spaceBelow));
					const minHeight = Math.min(computedMinHeight || 280, maxHeight);
					let top = "auto";
					let bottom = "auto";
					if (openAbove) {
						bottom = Math.max(VIEWPORT_MARGIN, viewportHeight - anchor.top + POPOVER_GAP);
						top = "auto";
					} else {
						top = Math.max(VIEWPORT_MARGIN, anchor.bottom + POPOVER_GAP);
						bottom = "auto";
					}
					setPortalPosition((previous) => {
						if (previous && previous.left === left && previous.top === top && previous.bottom === bottom && previous.maxHeight === maxHeight && previous.minHeight === minHeight) return previous;
						return {
							left,
							top,
							bottom,
							maxHeight,
							minHeight
						};
					});
				};
				updatePosition();
				window.addEventListener("resize", updatePosition);
				window.addEventListener("scroll", updatePosition, true);
				const viewport = window.visualViewport;
				viewport?.addEventListener("resize", updatePosition);
				viewport?.addEventListener("scroll", updatePosition);
				const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updatePosition);
				if (resizeObserver) {
					const anchorElement = anchorRef?.current;
					if (anchorElement) {
						resizeObserver.observe(anchorElement);
						if (anchorElement.parentElement) resizeObserver.observe(anchorElement.parentElement);
					}
					if (menuRef.current) resizeObserver.observe(menuRef.current);
				}
				return () => {
					window.removeEventListener("resize", updatePosition);
					window.removeEventListener("scroll", updatePosition, true);
					viewport?.removeEventListener("resize", updatePosition);
					viewport?.removeEventListener("scroll", updatePosition);
					resizeObserver?.disconnect();
				};
			}, [
				anchorRef,
				portal,
				data,
				loading,
				error,
				searchQuery,
				activeTab
			]);
			const entries = (0, react.useMemo)(() => {
				if (!data) return [];
				const rows = [
					...[...data.projectSkills, ...data.globalSkills].map((item) => ({
						type: "skill",
						item
					})),
					...[...data.projectMcps, ...data.globalMcps].map((item) => ({
						type: "mcp",
						item
					})),
					...(data.builtinTools ?? []).map((item) => ({
						type: "builtin",
						item
					}))
				];
				const query = searchQuery.trim().toLowerCase();
				return sortByEnabled(rows.map((row) => ({
					...row,
					enabled: row.item.enabled
				}))).filter((row) => {
					return (row.type === "mcp" ? [
						row.item.serverName,
						row.item.command,
						row.item.url,
						row.item.id
					] : [
						row.item.name,
						row.item.description,
						row.item.id
					]).some((value) => value?.toLowerCase().includes(query));
				});
			}, [data, searchQuery]);
			const category = (row, tab) => tab === "all" ? row.type !== "builtin" : row.type === tab;
			const visibleItems = entries.filter((row) => category(row, activeTab));
			function tabCount(tab) {
				const items = tab === activeTab ? visibleItems : entries.filter((row) => category(row, tab));
				return `${items.filter((row) => row.enabled).length}/${items.length}`;
			}
			function toggle(row) {
				const enabled = !row.item.enabled;
				if (row.type === "skill") {
					const { path, parentDir, filename, isBundle } = row.item;
					update("toggle-skill", {
						path,
						parentDir,
						filename,
						isBundle,
						enabled
					});
				} else if (row.type === "mcp") {
					const { id, serverName, scope, configPath } = row.item;
					update("toggle-mcp", {
						id,
						serverName,
						scope,
						configPath,
						enabled
					});
				} else update("toggle-builtin", {
					kind: "builtin",
					id: row.item.id,
					enabled
				});
			}
			function setMode(row, exposure) {
				update("set-mode", {
					kind: row.type,
					id: row.item.id,
					exposure,
					...row.type === "mcp" ? {
						scope: row.item.scope,
						configPath: row.item.configPath
					} : {}
				});
			}
			const menuStyle = portal ? {
				position: "fixed",
				left: portalPosition ? `${portalPosition.left}px` : 0,
				top: portalPosition?.top !== void 0 && portalPosition.top !== "auto" ? `${portalPosition.top}px` : "auto",
				bottom: portalPosition?.bottom !== void 0 && portalPosition.bottom !== "auto" ? `${portalPosition.bottom}px` : "auto",
				right: "auto",
				height: portalPosition ? `${portalPosition.maxHeight}px` : void 0,
				minHeight: portalPosition ? `${portalPosition.minHeight}px` : void 0,
				maxHeight: portalPosition ? `${portalPosition.maxHeight}px` : void 0,
				visibility: portalPosition ? "visible" : "hidden"
			} : void 0;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				ref: (node) => {
					menuRef.current = node;
					if (popoverRef) popoverRef.current = node;
				},
				className: McpSkillManager_module_css_default.popoverMenu,
				style: menuStyle,
				onClick: (e) => e.stopPropagation(),
				onMouseDown: (e) => e.stopPropagation(),
				onPointerDown: (e) => e.stopPropagation(),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpSkillManager_module_css_default.header,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: McpSkillManager_module_css_default.titleArea,
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", {
								className: McpSkillManager_module_css_default.title,
								children: "MCP & Skills"
							})
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: McpSkillManager_module_css_default.headerActions,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: McpSkillManager_module_css_default.iconBtn,
								disabled: loading,
								onClick: () => void update(),
								title: "刷新",
								"aria-label": "刷新",
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
									width: "13",
									height: "13",
									viewBox: "0 0 16 16",
									fill: "none",
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
										d: "M13.65 2.35A7.95 7.95 0 0 0 8 0C3.58 0 0 3.58 0 8s3.58 8 8 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 8 14c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L9 7h7V0l-2.35 2.35z",
										fill: "currentColor"
									})
								})
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: McpSkillManager_module_css_default.iconBtn,
								onClick: onClose,
								title: "关闭",
								"aria-label": "关闭",
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
									width: "13",
									height: "13",
									viewBox: "0 0 16 16",
									fill: "none",
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
										d: "M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5",
										stroke: "currentColor",
										strokeWidth: "1.5",
										strokeLinecap: "round"
									})
								})
							})]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpSkillManager_module_css_default.filterBar,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							ref: searchRef,
							type: "search",
							"aria-label": "搜索扩展",
							className: McpSkillManager_module_css_default.searchInput,
							placeholder: "搜索技能、MCP 服务或内置工具...",
							value: searchQuery,
							onChange: (e) => setSearchQuery(e.target.value),
							onKeyDown: (e) => {
								if (e.key === "Enter") e.preventDefault();
							}
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: McpSkillManager_module_css_default.tabs,
							role: "group",
							"aria-label": "扩展类型",
							children: Object.keys(tabs).map((tab) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								"aria-pressed": tab === activeTab,
								className: `${McpSkillManager_module_css_default.tabBtn} ${tab === activeTab ? McpSkillManager_module_css_default.tabBtnActive : ""}`,
								onClick: () => setActiveTab(tab),
								children: [
									tabs[tab],
									" (",
									tabCount(tab),
									")"
								]
							}, tab))
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpSkillManager_module_css_default.listContainer,
						ref: listRef,
						"aria-busy": loading,
						children: [
							error && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: McpSkillManager_module_css_default.emptyState,
								role: "alert",
								style: { color: "#ef4444" },
								children: ["加载失败: ", error]
							}),
							!data && loading && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: McpSkillManager_module_css_default.emptyState,
								role: "status",
								children: "加载中..."
							}),
							data && visibleItems.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: McpSkillManager_module_css_default.emptyState,
								children: activeTab === "builtin" && !data.modesAvailable ? "当前会话的工具管理不可用" : searchQuery ? "无匹配结果" : "暂无相关项"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: McpSkillManager_module_css_default.cardList,
								children: visibleItems.map((row) => {
									const { item } = row;
									const name = row.type === "mcp" ? row.item.serverName : item.name;
									const description = row.type === "mcp" ? [
										row.item.transport,
										[row.item.command, ...row.item.args ?? []].filter(Boolean).join(" "),
										row.item.url
									].filter(Boolean).join(" · ") : row.item.description;
									const folder = row.type === "skill" ? row.item.path : row.type === "mcp" ? row.item.configPath : void 0;
									const scope = "scope" in item ? {
										project: "项目",
										profile: "Profile",
										global: "全局"
									}[item.scope] : "";
									const typeBadge = {
										skill: McpSkillManager_module_css_default.badgeSkill,
										mcp: McpSkillManager_module_css_default.badgeMcp,
										builtin: McpSkillManager_module_css_default.badgeBuiltin
									}[row.type];
									return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: `${McpSkillManager_module_css_default.itemCard} ${item.enabled ? "" : McpSkillManager_module_css_default.itemCardDisabled}`,
										title: folder ? (row.type === "skill" ? "点击打开对应文件夹:" : "点击打开配置文件所在目录:") + "\n" + folder : void 0,
										onClick: folder ? () => void rpc.call("/mcp-skill-manager", "open-folder", { path: folder }).catch((e) => setError(e.message)) : void 0,
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: McpSkillManager_module_css_default.itemInfo,
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													className: McpSkillManager_module_css_default.itemTitleRow,
													children: [
														/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: McpSkillManager_module_css_default.itemName,
															title: name,
															children: name
														}),
														/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: `${McpSkillManager_module_css_default.itemBadge} ${typeBadge}`,
															children: row.type === "skill" ? "Skill" : tabs[row.type]
														}),
														"scope" in item && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: `${McpSkillManager_module_css_default.itemBadge} ${item.scope === "global" ? McpSkillManager_module_css_default.badgeGlobal : McpSkillManager_module_css_default.badgeProject}`,
															children: scope
														})
													]
												}), description && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
													className: McpSkillManager_module_css_default.itemDesc,
													title: description,
													children: description
												})]
											}),
											row.type !== "skill" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: McpSkillManager_module_css_default.modes,
												onClick: (e) => e.stopPropagation(),
												role: "group",
												"aria-label": name + " 的工具模式",
												children: exposures.map((mode) => {
													const selected = mode === (row.item.exposure ?? data?.defaultExposure ?? "direct");
													const unsupported = row.type === "builtin" && row.item.modes && !row.item.modes.includes(mode);
													return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														"aria-label": modeLabels[mode],
														title: unsupported ? "此工具不支持该模式" : !data?.modesAvailable ? "当前会话的工具管理不可用" : modeLabels[mode],
														"aria-pressed": selected,
														disabled: loading || !data?.modesAvailable || unsupported,
														onClick: () => {
															if (!selected) setMode(row, mode);
														},
														children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
															"aria-hidden": "true",
															viewBox: "0 0 24 24",
															width: "15",
															height: "15",
															fill: "none",
															stroke: "currentColor",
															strokeWidth: "1.8",
															strokeLinecap: "round",
															strokeLinejoin: "round",
															children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: modePaths[mode] })
														})
													}, mode);
												})
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: McpSkillManager_module_css_default.itemAction,
												onClick: (e) => e.stopPropagation(),
												children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Switch, {
													checked: item.enabled,
													disabled: loading,
													ariaLabel: "启用 " + name,
													onChange: () => toggle(row)
												})
											})
										]
									}, row.type + ":" + item.id);
								})
							})
						]
					})
				]
			});
		}
		//#endregion
		//#region src/client/McpSkillButton.tsx
		function McpSkillButton({ rpc, sessionId }) {
			const [open, setOpen] = (0, react.useState)(false);
			const [hovered, setHovered] = (0, react.useState)(false);
			const rootRef = (0, react.useRef)(null);
			const popoverRef = (0, react.useRef)(null);
			(0, react.useEffect)(() => {
				if (!open) return;
				const handlePointerDown = (e) => {
					const target = e.target;
					if (target && (rootRef.current?.contains(target) || popoverRef.current?.contains(target))) return;
					setOpen(false);
				};
				const handleKeyDown = (e) => {
					if (e.key === "Escape") setOpen(false);
				};
				document.addEventListener("pointerdown", handlePointerDown);
				document.addEventListener("keydown", handleKeyDown);
				return () => {
					document.removeEventListener("pointerdown", handlePointerDown);
					document.removeEventListener("keydown", handleKeyDown);
				};
			}, [open]);
			const popover = open ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpSkillPopover, {
				rpc,
				sessionId,
				onClose: () => setOpen(false),
				anchorRef: rootRef,
				popoverRef,
				portal: true
			}, sessionId) : null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				ref: rootRef,
				onMouseEnter: () => setHovered(true),
				onMouseLeave: () => setHovered(false),
				style: {
					display: "inline-flex",
					position: "relative",
					flex: "0 0 30px",
					width: 30,
					minWidth: 30,
					height: 30,
					alignItems: "center",
					justifyContent: "center"
				},
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					"aria-label": "MCP & Skills 管理",
					"aria-haspopup": "true",
					"aria-expanded": open,
					onClick: () => setOpen((prev) => !prev),
					style: {
						display: "inline-flex",
						alignItems: "center",
						justifyContent: "center",
						width: 30,
						height: 30,
						padding: 0,
						border: 0,
						borderRadius: 8,
						background: open ? "var(--dsw-alias-interactive-bg-hover-solid, rgba(255, 255, 255, 0.16))" : hovered ? "var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.08))" : "transparent",
						color: open ? "var(--dsw-alias-state-business-primary, #3b82f6)" : hovered ? "var(--dsw-alias-label-primary, #ffffff)" : "var(--dsw-alias-label-secondary, #94a3b8)",
						cursor: "pointer",
						transition: "all 0.15s ease"
					},
					children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
						width: "16",
						height: "16",
						viewBox: "0 0 24 24",
						fill: "none",
						stroke: "currentColor",
						strokeWidth: "1.8",
						strokeLinecap: "round",
						strokeLinejoin: "round",
						"aria-hidden": "true",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
								x: "3",
								y: "3",
								width: "7",
								height: "7",
								rx: "1.5"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
								x: "14",
								y: "3",
								width: "7",
								height: "7",
								rx: "1.5"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
								x: "3",
								y: "14",
								width: "7",
								height: "7",
								rx: "1.5"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M14 17.5h7M17.5 14v7" })
						]
					})
				}), typeof document === "undefined" ? popover : popover && (0, react_dom.createPortal)(popover, document.body)]
			});
		}
		//#endregion
		//#region src/client/index.ts
		const name = "dsh-mcp-skill-manager-client";
		const inject = ["slots", "connection"];
		function apply(ctx) {
			ctx.inject(["slots", "modelDirectories"], (scope) => {
				scope.slots.inject("conversation.input.right", () => scope.slots.register({
					name: "conversation.input.right",
					id: "mcp-skill-manager-button",
					order: 0,
					inject: (sessionId) => {
						return {
							sessionId,
							rpc: (scope.connection ?? ctx.connection ?? scope.get("connection") ?? ctx.get("connection"))?.rpc
						};
					}
				}, McpSkillButton));
			});
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map