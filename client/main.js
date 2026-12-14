'use strict';

(function () {
    const els = {
        btnRefresh: document.getElementById('btnRefresh'),
        chkAutoSelectComp: document.getElementById('chkAutoSelectComp'),
        selectComp: document.getElementById('selectComp'),
        compInfoBox: document.getElementById('compInfoBox'),
        compName: document.getElementById('compName'),
        compMeta: document.getElementById('compMeta'),

        rangeRadios: document.querySelectorAll('input[name="rangeMode"]'),
        customRangePanel: document.getElementById('customRangePanel'),
        inputStartFrame: document.getElementById('inputStartFrame'),
        inputEndFrame: document.getElementById('inputEndFrame'),
        frameRangeHint: document.getElementById('frameRangeHint'),
        btnUseWorkArea: document.getElementById('btnUseWorkArea'),

        btnResetSize: document.getElementById('btnResetSize'),
        inputFrameWidth: document.getElementById('inputFrameWidth'),
        inputFrameHeight: document.getElementById('inputFrameHeight'),
        chkLockAspect: document.getElementById('chkLockAspect'),
        chkTransparent: document.getElementById('chkTransparent'),
        bgColorWrap: document.getElementById('bgColorWrap'),
        inputBgColor: document.getElementById('inputBgColor'),
        inputColumns: document.getElementById('inputColumns'),

        previewFrames: document.getElementById('previewFrames'),
        previewGrid: document.getElementById('previewGrid'),
        previewSheetSize: document.getElementById('previewSheetSize'),
        sizeWarning: document.getElementById('sizeWarning'),

        inputOutputDir: document.getElementById('inputOutputDir'),
        btnBrowseDir: document.getElementById('btnBrowseDir'),
        inputFileName: document.getElementById('inputFileName'),
        chkOverwrite: document.getElementById('chkOverwrite'),

        selectTemplate: document.getElementById('selectTemplate'),
        templateHint: document.getElementById('templateHint'),

        btnExport: document.getElementById('btnExport'),
        progressWrap: document.getElementById('progressWrap'),
        progressFill: document.getElementById('progressFill'),
        statusBox: document.getElementById('statusBox'),
        statusText: document.getElementById('statusText'),
        btnOpenOutput: document.getElementById('btnOpenOutput')
    };

    function showFatalError(msg) {
        if (!els.statusBox || !els.statusText) return;
        els.statusBox.classList.remove('hidden', 'status-success', 'status-warning');
        els.statusBox.classList.add('status-error');
        els.statusText.textContent = msg;
        if (els.btnOpenOutput) els.btnOpenOutput.classList.add('hidden');
    }

    // ========================================================================
    // Safe Node.js + Local Module Loader (CEP --mixed-context / cep_node safe)
    // ========================================================================
    const nodeRequire = (typeof window.cep_node !== 'undefined' && typeof window.cep_node.require === 'function')
        ? window.cep_node.require
        : (typeof require === 'function' ? require : null);

    if (!nodeRequire) {
        showFatalError('Node.js ランタイムが有効化されていません。manifest.xml の --enable-nodejs 設定を確認してください。');
        return;
    }

    let fs, os, path, execFile, csInterface, stitcher, extRootPath;
    try {
        fs = nodeRequire('fs');
        os = nodeRequire('os');
        path = nodeRequire('path');
        execFile = nodeRequire('child_process').execFile;
        csInterface = new window.CSInterface();

        // Resolve absolute extension root path (CEP relative require resolves from AE cwd, NOT client/)
        extRootPath = csInterface.getSystemPath(window.SystemPath.EXTENSION);
        if (!extRootPath && window.location && window.location.pathname) {
            let loc = decodeURI(window.location.pathname);
            if (/^\/[A-Za-z]:/.test(loc)) loc = loc.slice(1);
            extRootPath = path.resolve(path.dirname(loc), '..');
        }
        extRootPath = path.resolve(extRootPath);

        const stitcherPath = path.join(extRootPath, 'client', 'core', 'stitcher.js');
        stitcher = nodeRequire(stitcherPath);
    } catch (initErr) {
        showFatalError('パネル初期化エラー: ' + (initErr && initErr.message ? initErr.message : String(initErr)));
        return;
    }

    const STORAGE_KEY = 'sprite_ae_exporter_settings_v1';
    const AUTO_POLL_INTERVAL_MS = 1200;

    // ========================================================================
    // State
    // ========================================================================
    const state = {
        comp: null,
        allComps: [],
        manualCompId: 0,
        defaultOutputDir: '',
        templatesLoaded: false,
        recommendedTemplate: '',
        recommendedKind: '',
        exporting: false,
        refreshInFlight: false,
        lastFocusSyncAt: 0,
        lastOutputPath: '',
        aspectRatio: 1
    };

    // ========================================================================
    // CEP / ExtendScript Bridge Helpers
    // ========================================================================
    function evalScriptAsync(script) {
        return new Promise((resolve, reject) => {
            csInterface.evalScript(script, (result) => {
                if (result === 'EvalScript error.' || result === undefined || result === null) {
                    reject(new Error('After Effects スクリプトの実行に失敗しました。'));
                    return;
                }
                resolve(result);
            });
        });
    }

    async function ensureHostLoaded() {
        const check = await evalScriptAsync('typeof $.global.__SpriteAE');
        if (check === 'object') return;
        const hostPath = path.join(extRootPath, 'host', 'index.jsx').replace(/\\/g, '/');
        await evalScriptAsync('$.evalFile("' + hostPath.replace(/"/g, '\\"') + '")');
        const recheck = await evalScriptAsync('typeof $.global.__SpriteAE');
        if (recheck !== 'object') {
            throw new Error('ホストスクリプト (host/index.jsx) の読み込みに失敗しました: ' + hostPath);
        }
    }

    async function callHostJson(expr) {
        await ensureHostLoaded();
        const raw = await evalScriptAsync(expr);
        try {
            return JSON.parse(raw);
        } catch (e) {
            throw new Error('After Effects からの応答を解析できませんでした: ' + raw);
        }
    }

    // ========================================================================
    // Settings Persistence
    // ========================================================================
    function loadSavedSettings() {
        try {
            const raw = window.localStorage.getItem(STORAGE_KEY);
            if (!raw) return;
            const cfg = JSON.parse(raw);
            if (typeof cfg.autoSelectComp === 'boolean') els.chkAutoSelectComp.checked = cfg.autoSelectComp;
            if (cfg.frameWidth > 0) els.inputFrameWidth.value = String(cfg.frameWidth);
            if (cfg.frameHeight > 0) els.inputFrameHeight.value = String(cfg.frameHeight);
            if (typeof cfg.lockAspect === 'boolean') els.chkLockAspect.checked = cfg.lockAspect;
            if (typeof cfg.transparent === 'boolean') els.chkTransparent.checked = cfg.transparent;
            if (cfg.backgroundColor) els.inputBgColor.value = cfg.backgroundColor;
            if (cfg.columns !== undefined && cfg.columns !== null && cfg.columns !== '') {
                els.inputColumns.value = String(cfg.columns);
            }
            if (cfg.outputDir) els.inputOutputDir.value = cfg.outputDir;
            if (typeof cfg.overwrite === 'boolean') els.chkOverwrite.checked = cfg.overwrite;
        } catch (e) {
            // Ignore corrupted storage
        }
        updateTransparencyUI();
    }

    function saveSettings() {
        try {
            const cfg = {
                autoSelectComp: els.chkAutoSelectComp.checked,
                frameWidth: parseInt(els.inputFrameWidth.value, 10) || 256,
                frameHeight: parseInt(els.inputFrameHeight.value, 10) || 256,
                lockAspect: els.chkLockAspect.checked,
                transparent: els.chkTransparent.checked,
                backgroundColor: els.inputBgColor.value || '#000000',
                columns: els.inputColumns.value.trim(),
                outputDir: els.inputOutputDir.value.trim(),
                overwrite: els.chkOverwrite.checked
            };
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
        } catch (e) {}
    }

    // ========================================================================
    // UI Helpers
    // ========================================================================
    function getRangeMode() {
        for (const r of els.rangeRadios) {
            if (r.checked) return r.value;
        }
        return 'all';
    }

    function updateRangeModeUI() {
        const isCustom = getRangeMode() === 'custom';
        els.customRangePanel.classList.toggle('disabled', !isCustom);
        els.inputStartFrame.disabled = !isCustom || !state.comp;
        els.inputEndFrame.disabled = !isCustom || !state.comp;
        els.btnUseWorkArea.disabled = !isCustom || !state.comp;
        updatePreview();
    }

    function updateTransparencyUI() {
        els.bgColorWrap.classList.toggle('hidden', els.chkTransparent.checked);
    }

    function sanitizeWindowsFileName(name) {
        return String(name || 'spritesheet')
            .replace(/[\\/:*?"<>|]/g, '_')
            .replace(/\s+/g, '_')
            .replace(/^\.+|\.+$/g, '') || 'spritesheet';
    }

    function formatBytes(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
    }

    function setStatus(type, message, showOpenButton) {
        els.statusBox.classList.remove('hidden', 'status-success', 'status-error', 'status-warning');
        if (type === 'success') els.statusBox.classList.add('status-success');
        else if (type === 'error') els.statusBox.classList.add('status-error');
        else if (type === 'warning') els.statusBox.classList.add('status-warning');

        els.statusText.textContent = message;
        els.btnOpenOutput.classList.toggle('hidden', !showOpenButton);
    }

    function setProgress(percent) {
        if (percent === null) {
            els.progressWrap.classList.add('hidden');
            els.progressFill.style.width = '0%';
        } else {
            els.progressWrap.classList.remove('hidden');
            els.progressFill.style.width = Math.max(0, Math.min(100, percent)) + '%';
        }
    }

    function getActiveFrameBounds() {
        if (!state.comp) return null;
        const maxIdx = Math.max(0, state.comp.totalFrames - 1);
        if (getRangeMode() === 'all') {
            return { startFrame: 0, endFrame: maxIdx, frameCount: maxIdx + 1 };
        }
        let s = parseInt(els.inputStartFrame.value, 10);
        let e = parseInt(els.inputEndFrame.value, 10);
        if (isNaN(s)) s = 0;
        if (isNaN(e)) e = maxIdx;
        s = Math.max(0, Math.min(maxIdx, s));
        e = Math.max(0, Math.min(maxIdx, e));
        if (s > e) {
            return { startFrame: s, endFrame: e, frameCount: 0, invalid: true };
        }
        return { startFrame: s, endFrame: e, frameCount: e - s + 1 };
    }

    function updatePreview() {
        const fw = parseInt(els.inputFrameWidth.value, 10) || 0;
        const fh = parseInt(els.inputFrameHeight.value, 10) || 0;
        const manualCols = parseInt(els.inputColumns.value, 10) || 0;

        const bounds = getActiveFrameBounds();
        if (!bounds || bounds.invalid || fw <= 0 || fh <= 0) {
            els.previewFrames.textContent = bounds && bounds.invalid ? '開始 <= 終了にしてください' : '-';
            els.previewGrid.textContent = '-';
            els.previewSheetSize.textContent = '-';
            els.sizeWarning.classList.add('hidden');
            return;
        }

        const { cols, rows } = stitcher.calculateGrid(bounds.frameCount, manualCols);
        const sheetW = cols * fw;
        const sheetH = rows * fh;

        els.previewFrames.textContent =
            bounds.frameCount + ' フレーム (' + bounds.startFrame + ' 〜 ' + bounds.endFrame + ')';
        els.previewGrid.textContent = cols + ' 列 × ' + rows + ' 行';
        els.previewSheetSize.textContent = sheetW.toLocaleString() + ' × ' + sheetH.toLocaleString() + ' px';

        const totalBytes = sheetW * sheetH * 4;
        if (totalBytes > 1024 * 1024 * 1024) {
            els.sizeWarning.textContent = '⚠ シート解像度が上限を超えています。1フレーム解像度を下げるかフレーム数を減らしてください。';
            els.sizeWarning.classList.remove('hidden');
        } else if (sheetW > 8192 || sheetH > 8192) {
            els.sizeWarning.textContent = '⚠ 8192px を超える高解像度シートです。書き出しに時間がかかる場合があります。';
            els.sizeWarning.classList.remove('hidden');
        } else if (sheetW > 4096 || sheetH > 4096) {
            els.sizeWarning.textContent = '補足: 4096px を超えています（一部ゲームエンジン／モバイル端末のテクスチャ上限に注意）。';
            els.sizeWarning.classList.remove('hidden');
        } else {
            els.sizeWarning.classList.add('hidden');
        }
    }

    function updateCompDropdown(allComps, selectedId) {
        const list = Array.isArray(allComps) ? allComps : [];
        const sig = list.map((c) => c.id + ':' + c.name).join('|');
        const prevSig = els.selectComp.dataset.sig || '';

        if (sig !== prevSig) {
            els.selectComp.innerHTML = '';
            if (list.length === 0) {
                const opt = document.createElement('option');
                opt.value = '';
                opt.textContent = '（コンポジションなし）';
                els.selectComp.appendChild(opt);
            } else {
                list.forEach((c) => {
                    const opt = document.createElement('option');
                    opt.value = String(c.id);
                    opt.textContent = c.name;
                    els.selectComp.appendChild(opt);
                });
            }
            els.selectComp.dataset.sig = sig;
        }

        if (selectedId && list.some((c) => c.id === selectedId)) {
            els.selectComp.value = String(selectedId);
        } else if (list.length === 0) {
            els.selectComp.value = '';
        }
    }

    function populateTemplates(templates, recommendedTemplate, recommendedKind) {
        const prevVal = els.selectTemplate.value;
        els.selectTemplate.innerHTML = '';

        const autoOpt = document.createElement('option');
        autoOpt.value = '__AUTO__';
        if (recommendedTemplate) {
            autoOpt.textContent = '自動検出（推奨: ' + recommendedTemplate + '）';
        } else {
            autoOpt.textContent = '自動検出（PNG / TIFFアルファ / 簡易）';
        }
        els.selectTemplate.appendChild(autoOpt);

        if (Array.isArray(templates)) {
            templates.forEach((name) => {
                const opt = document.createElement('option');
                opt.value = name;
                opt.textContent = name;
                els.selectTemplate.appendChild(opt);
            });
        }

        const fbOpt = document.createElement('option');
        fbOpt.value = '__SAVE_FRAME_FALLBACK__';
        fbOpt.textContent = '簡易モード（saveFrameToPng / テンプレート不要）';
        els.selectTemplate.appendChild(fbOpt);

        const exists = Array.from(els.selectTemplate.options).some((o) => o.value === prevVal);
        els.selectTemplate.value = exists ? prevVal : '__AUTO__';

        if (recommendedTemplate) {
            els.templateHint.textContent =
                '検出済み推奨テンプレート: 「' + recommendedTemplate + '」 (' +
                (recommendedKind === 'png' ? 'PNG' : 'TIFF') + ' 連番出力 → 自動PNG結合)';
        } else {
            els.templateHint.textContent =
                'PNG / TIFF テンプレートが未検出のため、自動時は簡易モードで動作します。';
        }
    }

    // ========================================================================
    // Actions
    // ========================================================================
    async function refreshCompInfo(options) {
        const opts = options || {};
        const includeTemplates = !!opts.includeTemplates;
        const silent = !!opts.silent;

        if (state.exporting || state.refreshInFlight) return;
        state.refreshInFlight = true;

        try {
            const forcedId = els.chkAutoSelectComp.checked ? 0 : (state.manualCompId || 0);
            const res = await callHostJson(
                '__SpriteAE.getActiveCompInfo(' +
                (includeTemplates ? 'true' : 'false') + ',' +
                forcedId +
                ')'
            );

            if (res.defaultOutputDir) {
                state.defaultOutputDir = res.defaultOutputDir;
                if (!els.inputOutputDir.value.trim()) {
                    els.inputOutputDir.value = res.defaultOutputDir;
                }
            }

            state.allComps = Array.isArray(res.allComps) ? res.allComps : [];

            if (!res.ok || !res.comp) {
                state.comp = null;
                updateCompDropdown(state.allComps, 0);
                els.compInfoBox.classList.add('comp-empty');
                els.compName.textContent = 'コンポジション未選択';
                els.compMeta.textContent = res.error || 'コンポジションを選択してください。';
                els.frameRangeHint.textContent = '有効範囲: -';
                updateRangeModeUI();
                return;
            }

            const prevCompId = state.comp ? state.comp.id : null;
            const comp = res.comp;
            state.comp = comp;
            state.aspectRatio = comp.width / Math.max(1, comp.height);

            updateCompDropdown(state.allComps, comp.id);

            els.compInfoBox.classList.remove('comp-empty');
            els.compName.textContent = comp.name;
            els.compMeta.textContent =
                comp.width + ' × ' + comp.height + ' px  |  ' +
                Number(comp.frameRate).toFixed(2).replace(/\.00$/, '') + ' fps  |  ' +
                comp.totalFrames + ' フレーム (0〜' + (comp.totalFrames - 1) + ')';

            const maxIdx = Math.max(0, comp.totalFrames - 1);
            els.inputStartFrame.max = String(maxIdx);
            els.inputEndFrame.max = String(maxIdx);
            els.frameRangeHint.textContent = '有効範囲: 0 〜 ' + maxIdx;

            if (prevCompId !== comp.id) {
                els.inputStartFrame.value = '0';
                els.inputEndFrame.value = String(maxIdx);
                els.inputFileName.placeholder = sanitizeWindowsFileName(comp.name) + '_spritesheet.png';
            } else {
                const curS = Math.max(0, Math.min(maxIdx, parseInt(els.inputStartFrame.value, 10) || 0));
                const curE = Math.max(curS, Math.min(maxIdx, parseInt(els.inputEndFrame.value, 10) || maxIdx));
                els.inputStartFrame.value = String(curS);
                els.inputEndFrame.value = String(curE);
            }

            if (includeTemplates && Array.isArray(res.templates)) {
                state.templatesLoaded = true;
                state.recommendedTemplate = res.recommendedTemplate || '';
                state.recommendedKind = res.recommendedKind || '';
                populateTemplates(res.templates, state.recommendedTemplate, state.recommendedKind);
            }

            updateRangeModeUI();
        } catch (err) {
            if (!silent) {
                setStatus('error', err.message || String(err), false);
            }
        } finally {
            state.refreshInFlight = false;
        }
    }

    function triggerQuickAutoSync() {
        if (!els.chkAutoSelectComp.checked || state.exporting) return;
        const now = Date.now();
        if (now - state.lastFocusSyncAt < 400) return;
        state.lastFocusSyncAt = now;
        refreshCompInfo({ includeTemplates: !state.templatesLoaded, silent: true });
    }

    async function browseOutputFolder() {
        try {
            const initial = els.inputOutputDir.value.trim() || state.defaultOutputDir || '';
            const res = await callHostJson(
                '__SpriteAE.selectOutputFolder("' + encodeURIComponent(initial) + '")'
            );
            if (res && res.ok && res.path) {
                els.inputOutputDir.value = res.path;
                saveSettings();
            }
        } catch (err) {
            setStatus('error', 'フォルダ選択エラー: ' + (err.message || err), false);
        }
    }

    function cleanupTempDir(tempDir) {
        try {
            if (fs.existsSync(tempDir)) {
                fs.rmSync(tempDir, { recursive: true, force: true });
            }
        } catch (e) {
            try {
                const files = fs.readdirSync(tempDir);
                for (const f of files) {
                    fs.unlinkSync(path.join(tempDir, f));
                }
                fs.rmdirSync(tempDir);
            } catch (e2) {}
        }
    }

    function openOutputInExplorer(filePath) {
        if (!filePath) return;
        const normalized = path.normalize(filePath);
        if (process.platform === 'win32') {
            execFile('explorer.exe', ['/select,' + normalized]);
        } else if (process.platform === 'darwin') {
            execFile('open', ['-R', normalized]);
        }
    }

    async function runExport() {
        if (state.exporting) return;

        await refreshCompInfo({ includeTemplates: !state.templatesLoaded, silent: false });
        if (!state.comp) {
            setStatus('error', 'コンポジションが選択されていません。タイムラインまたはプロジェクトパネルで選択してください。', false);
            return;
        }

        const bounds = getActiveFrameBounds();
        if (!bounds || bounds.invalid || bounds.frameCount <= 0) {
            setStatus('error', '書き出し範囲が不正です。開始フレームは終了フレーム以下にしてください。', false);
            return;
        }

        const fw = parseInt(els.inputFrameWidth.value, 10);
        const fh = parseInt(els.inputFrameHeight.value, 10);
        if (!fw || fw <= 0 || !fh || fh <= 0) {
            setStatus('error', '1フレームの幅と高さには 1 以上の整数を指定してください。', false);
            return;
        }

        const outputDir = els.inputOutputDir.value.trim();
        if (!outputDir) {
            setStatus('error', '保存先フォルダを指定してください。', false);
            return;
        }

        let fileName = els.inputFileName.value.trim();
        if (!fileName) {
            fileName = sanitizeWindowsFileName(state.comp.name) + '_spritesheet.png';
        } else {
            fileName = sanitizeWindowsFileName(fileName);
            if (!/\.png$/i.test(fileName)) {
                fileName += '.png';
            }
        }

        const desiredOutputPath = path.join(outputDir, fileName);
        const manualCols = parseInt(els.inputColumns.value, 10) || 0;
        const transparent = els.chkTransparent.checked;
        const backgroundColor = els.inputBgColor.value || '#000000';
        const overwrite = els.chkOverwrite.checked;
        const templateName = els.selectTemplate.value || '__AUTO__';
        const targetCompId = state.comp.id;

        saveSettings();

        state.exporting = true;
        els.btnExport.disabled = true;
        els.btnRefresh.disabled = true;
        els.selectComp.disabled = true;
        setProgress(5);
        setStatus('info', '1/2 After Effects でフレームを書き出しています (' + bounds.frameCount + ' フレーム)...', false);

        const tempDir = path.join(
            os.tmpdir(),
            'sprite_ae_' + Date.now() + '_' + Math.floor(Math.random() * 100000)
        );

        try {
            fs.mkdirSync(tempDir, { recursive: true });

            const renderExpr =
                '__SpriteAE.renderCompFrames(' +
                targetCompId + ',' +
                '"' + encodeURIComponent(tempDir) + '",' +
                bounds.startFrame + ',' +
                bounds.endFrame + ',' +
                (transparent ? 'true' : 'false') + ',' +
                '"' + encodeURIComponent(templateName) + '"' +
                ')';

            const renderRes = await callHostJson(renderExpr);
            if (!renderRes || !renderRes.ok) {
                throw new Error((renderRes && renderRes.error) || 'フレーム書き出しに失敗しました。');
            }

            setProgress(50);
            setStatus('info', '2/2 フレーム画像をリサイズ・スプライトシートに結合しています...', false);

            await new Promise((r) => setTimeout(r, 30));

            const frameFiles = stitcher.listSortedFrameFiles(tempDir, renderRes.frameCount);
            if (frameFiles.length === 0) {
                throw new Error(
                    'レンダリングされた一時画像ファイルが見つかりませんでした。' +
                    '使用テンプレート（「' + (renderRes.templateUsed || '不明') + '」）が PNG または TIFF シーケンス出力になっているか確認してください。'
                );
            }

            const result = stitcher.stitchFrames({
                frameFiles,
                frameWidth: fw,
                frameHeight: fh,
                manualCols,
                transparent,
                backgroundColor,
                outputPath: desiredOutputPath,
                overwrite,
                onProgress: (cur, total) => {
                    setProgress(50 + Math.round((cur / total) * 45));
                }
            });

            setProgress(100);
            state.lastOutputPath = result.outputPath;

            let summary =
                '出力完了!\n' +
                'ファイル: ' + result.outputPath + '\n' +
                'サイズ: ' + result.sheetWidth + ' × ' + result.sheetHeight + ' px (' +
                result.cols + '列 × ' + result.rows + '行 / ' + result.frameCount + 'フレーム)\n' +
                '1フレーム: ' + result.frameWidth + ' × ' + result.frameHeight + ' px | ' +
                '容量: ' + formatBytes(result.fileSizeBytes);

            if (renderRes.warning) {
                summary += '\n※ ' + renderRes.warning;
                setStatus('warning', summary, true);
            } else {
                setStatus('success', summary, true);
            }
        } catch (err) {
            setProgress(null);
            setStatus('error', 'エラー: ' + (err.message || String(err)), false);
        } finally {
            cleanupTempDir(tempDir);
            state.exporting = false;
            els.btnExport.disabled = false;
            els.btnRefresh.disabled = false;
            els.selectComp.disabled = false;
        }
    }

    // ========================================================================
    // Event Listeners
    // ========================================================================
    els.btnRefresh.addEventListener('click', () => {
        refreshCompInfo({ includeTemplates: true, silent: false });
    });

    els.chkAutoSelectComp.addEventListener('change', () => {
        if (els.chkAutoSelectComp.checked) {
            state.manualCompId = 0;
        } else if (state.comp) {
            state.manualCompId = state.comp.id;
        }
        saveSettings();
        refreshCompInfo({ includeTemplates: !state.templatesLoaded, silent: false });
    });

    els.selectComp.addEventListener('change', () => {
        const pickedId = parseInt(els.selectComp.value, 10) || 0;
        if (pickedId > 0) {
            // Manual selection locks onto picked comp until Auto Select is re-enabled
            els.chkAutoSelectComp.checked = false;
            state.manualCompId = pickedId;
            saveSettings();
            refreshCompInfo({ includeTemplates: !state.templatesLoaded, silent: false });
        }
    });

    for (const radio of els.rangeRadios) {
        radio.addEventListener('change', updateRangeModeUI);
    }

    els.inputStartFrame.addEventListener('input', updatePreview);
    els.inputEndFrame.addEventListener('input', updatePreview);

    els.btnUseWorkArea.addEventListener('click', () => {
        if (!state.comp) return;
        els.inputStartFrame.value = String(state.comp.workAreaStartFrame);
        els.inputEndFrame.value = String(state.comp.workAreaEndFrame);
        updatePreview();
    });

    els.btnResetSize.addEventListener('click', () => {
        if (!state.comp) return;
        els.inputFrameWidth.value = String(state.comp.width);
        els.inputFrameHeight.value = String(state.comp.height);
        state.aspectRatio = state.comp.width / Math.max(1, state.comp.height);
        saveSettings();
        updatePreview();
    });

    els.inputFrameWidth.addEventListener('input', () => {
        if (els.chkLockAspect.checked && state.aspectRatio > 0) {
            const w = parseInt(els.inputFrameWidth.value, 10);
            if (w > 0) {
                els.inputFrameHeight.value = String(Math.max(1, Math.round(w / state.aspectRatio)));
            }
        }
        saveSettings();
        updatePreview();
    });

    els.inputFrameHeight.addEventListener('input', () => {
        if (els.chkLockAspect.checked && state.aspectRatio > 0) {
            const h = parseInt(els.inputFrameHeight.value, 10);
            if (h > 0) {
                els.inputFrameWidth.value = String(Math.max(1, Math.round(h * state.aspectRatio)));
            }
        }
        saveSettings();
        updatePreview();
    });

    els.chkLockAspect.addEventListener('change', () => {
        if (els.chkLockAspect.checked) {
            const w = parseInt(els.inputFrameWidth.value, 10);
            const h = parseInt(els.inputFrameHeight.value, 10);
            if (state.comp) {
                state.aspectRatio = state.comp.width / Math.max(1, state.comp.height);
            } else if (w > 0 && h > 0) {
                state.aspectRatio = w / h;
            }
        }
        saveSettings();
    });

    els.chkTransparent.addEventListener('change', () => {
        updateTransparencyUI();
        saveSettings();
    });

    els.inputBgColor.addEventListener('input', saveSettings);

    els.inputColumns.addEventListener('input', () => {
        saveSettings();
        updatePreview();
    });

    els.inputOutputDir.addEventListener('change', saveSettings);
    els.chkOverwrite.addEventListener('change', saveSettings);
    els.btnBrowseDir.addEventListener('click', browseOutputFolder);
    els.btnExport.addEventListener('click', runExport);
    els.btnOpenOutput.addEventListener('click', () => openOutputInExplorer(state.lastOutputPath));

    // Auto-sync when panel gains focus, mouse enters, or on lightweight interval
    window.addEventListener('focus', triggerQuickAutoSync);
    document.addEventListener('mouseenter', triggerQuickAutoSync);
    window.setInterval(() => {
        if (!els.chkAutoSelectComp.checked || state.exporting) return;
        refreshCompInfo({ includeTemplates: !state.templatesLoaded, silent: true });
    }, AUTO_POLL_INTERVAL_MS);

    // ========================================================================
    // Initialization
    // ========================================================================
    loadSavedSettings();
    updateRangeModeUI();
    refreshCompInfo({ includeTemplates: true, silent: false });
})();
