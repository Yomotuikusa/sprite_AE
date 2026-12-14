/*
 * Sprite Sheet Exporter - After Effects 2026 Host ExtendScript (Strict ES3)
 * Pure ASCII + UTF-8 BOM safe for Japanese Windows 11 / AE 2026 (v26.x)
 */
(function (globalObj) {
    // ========================================================================
    // Minimal ES3 JSON Serializer (UTF-8 / Windows backslash safe)
    // ========================================================================
    function escapeJsonString(str) {
        var s = String(str);
        var out = "\"";
        for (var i = 0; i < s.length; i++) {
            var ch = s.charAt(i);
            var code = s.charCodeAt(i);
            if (ch === "\"") out += "\\\"";
            else if (ch === "\\") out += "\\\\";
            else if (ch === "\b") out += "\\b";
            else if (ch === "\f") out += "\\f";
            else if (ch === "\n") out += "\\n";
            else if (ch === "\r") out += "\\r";
            else if (ch === "\t") out += "\\t";
            else if (code < 0x20) {
                var hex = code.toString(16);
                while (hex.length < 4) hex = "0" + hex;
                out += "\\u" + hex;
            } else {
                out += ch;
            }
        }
        return out + "\"";
    }

    function toJSON(val) {
        if (val === null || val === undefined) return "null";
        var t = typeof val;
        if (t === "boolean") return val ? "true" : "false";
        if (t === "number") return isFinite(val) ? String(val) : "null";
        if (t === "string") return escapeJsonString(val);
        if (val instanceof Array) {
            var arrParts = [];
            for (var i = 0; i < val.length; i++) {
                arrParts.push(toJSON(val[i]));
            }
            return "[" + arrParts.join(",") + "]";
        }
        if (t === "object") {
            var objParts = [];
            for (var k in val) {
                if (val.hasOwnProperty(k)) {
                    objParts.push(escapeJsonString(k) + ":" + toJSON(val[k]));
                }
            }
            return "{" + objParts.join(",") + "}";
        }
        return "null";
    }

    // ========================================================================
    // Helpers
    // ========================================================================
    function safeDecode(encoded) {
        if (!encoded) return "";
        try {
            return decodeURIComponent(String(encoded));
        } catch (e) {
            return String(encoded);
        }
    }

    function findCompById(compId) {
        if (!app.project || !compId || compId <= 0) return null;
        try {
            if (typeof app.project.itemByID === "function") {
                var found = app.project.itemByID(compId);
                if (found && (found instanceof CompItem)) return found;
            }
        } catch (e) {}
        try {
            for (var i = 1; i <= app.project.numItems; i++) {
                var it = app.project.item(i);
                if ((it instanceof CompItem) && it.id === compId) {
                    return it;
                }
            }
        } catch (e2) {}
        return null;
    }

    function listAllComps() {
        var comps = [];
        if (!app.project) return comps;
        try {
            for (var i = 1; i <= app.project.numItems; i++) {
                var it = app.project.item(i);
                if (it instanceof CompItem) {
                    comps.push({
                        id: it.id,
                        name: it.name
                    });
                }
            }
        } catch (e) {}
        return comps;
    }

    function detectLiveSelectedComp() {
        if (!app.project) return null;

        // 1. Active timeline / comp viewer / single project panel selection
        try {
            if (app.project.activeItem && (app.project.activeItem instanceof CompItem)) {
                return app.project.activeItem;
            }
        } catch (e1) {}

        // 2. Project panel selection (first CompItem)
        try {
            var sel = app.project.selection;
            if (sel && sel.length > 0) {
                for (var i = 0; i < sel.length; i++) {
                    if (sel[i] instanceof CompItem) {
                        return sel[i];
                    }
                }
            }
        } catch (e2) {}

        // 3. Active viewer (newer AE APIs if available)
        try {
            if (app.activeViewer && app.activeViewer.item && (app.activeViewer.item instanceof CompItem)) {
                return app.activeViewer.item;
            }
        } catch (e3) {}

        return null;
    }

    function getTargetComp(forcedCompId) {
        if (!app.project) return null;

        // Explicit comp ID requested by panel
        if (forcedCompId && forcedCompId > 0) {
            var byId = findCompById(forcedCompId);
            if (byId) return byId;
        }

        // Live active / selected comp in AE
        var live = detectLiveSelectedComp();
        if (live) {
            globalObj.__SpriteAE_lastCompId = live.id;
            return live;
        }

        // Fallback to last known active comp (protects against CEP panel click focus loss)
        if (globalObj.__SpriteAE_lastCompId) {
            var cached = findCompById(globalObj.__SpriteAE_lastCompId);
            if (cached) return cached;
        }

        // Fallback: if project contains exactly one composition, select it automatically
        var all = listAllComps();
        if (all.length === 1) {
            var only = findCompById(all[0].id);
            if (only) {
                globalObj.__SpriteAE_lastCompId = only.id;
                return only;
            }
        }

        return null;
    }

    function serializeComp(comp) {
        var fd = comp.frameDuration;
        var totalFrames = Math.max(1, Math.round(comp.duration / fd));
        var waStart = Math.max(0, Math.round(comp.workAreaStart / fd));
        var waCount = Math.max(1, Math.round(comp.workAreaDuration / fd));
        var waEnd = Math.min(totalFrames - 1, waStart + waCount - 1);
        var displayStartFrame = Math.round(comp.displayStartTime / fd);

        return {
            id: comp.id,
            name: comp.name,
            width: comp.width,
            height: comp.height,
            frameRate: comp.frameRate,
            duration: comp.duration,
            totalFrames: totalFrames,
            workAreaStartFrame: waStart,
            workAreaEndFrame: waEnd,
            displayStartFrame: displayStartFrame
        };
    }

    function getDefaultOutputDir() {
        try {
            if (app.project && app.project.file && app.project.file.parent) {
                return app.project.file.parent.fsName;
            }
        } catch (e) {}
        try {
            return Folder.desktop.fsName;
        } catch (e2) {}
        return "";
    }

    function containsIgnoreCase(haystack, needle) {
        return String(haystack).toLowerCase().indexOf(String(needle).toLowerCase()) >= 0;
    }

    function isHiddenTemplate(name) {
        return String(name).indexOf("_HIDDEN") === 0;
    }

    function classifyTemplate(name) {
        var isPng = containsIgnoreCase(name, "png");
        var isTiff = containsIgnoreCase(name, "tiff") || containsIgnoreCase(name, "tif");
        var hasAlpha = containsIgnoreCase(name, "alpha") || String(name).indexOf("\u30a2\u30eb\u30d5\u30a1") >= 0;

        if (isPng && hasAlpha) return { kind: "png", priority: 1 };
        if (isPng) return { kind: "png", priority: 2 };
        if (isTiff && hasAlpha) return { kind: "tiff", priority: 3 };
        if (isTiff) return { kind: "tiff", priority: 4 };
        return { kind: "other", priority: 99 };
    }

    function pickBestTemplate(templateList) {
        var bestName = "";
        var bestKind = "fallback";
        var bestPriority = 999;

        for (var i = 0; i < templateList.length; i++) {
            var name = templateList[i];
            if (isHiddenTemplate(name)) continue;
            var info = classifyTemplate(name);
            if (info.priority < bestPriority) {
                bestPriority = info.priority;
                bestName = name;
                bestKind = info.kind;
            }
        }
        return { name: bestName, kind: bestKind };
    }

    function listOutputModuleTemplates(comp) {
        var result = [];
        var rqItem = null;
        try {
            rqItem = app.project.renderQueue.items.add(comp);
            var om = rqItem.outputModule(1);
            var rawTemplates = om.templates;
            for (var i = 0; i < rawTemplates.length; i++) {
                if (!isHiddenTemplate(rawTemplates[i])) {
                    result.push(String(rawTemplates[i]));
                }
            }
        } catch (e) {
            // Non-fatal
        } finally {
            if (rqItem) {
                try { rqItem.remove(); } catch (e2) {}
            }
        }
        return result;
    }

    function tryApplyBestRenderSettings(rqItem) {
        var candidates = ["\u6700\u826f\u8a2d\u5b9a", "Best Settings"];
        for (var i = 0; i < candidates.length; i++) {
            try {
                rqItem.applyTemplate(candidates[i]);
                return;
            } catch (e) {}
        }
    }

    function tryEnsureAlphaChannel(om) {
        try {
            var current = om.getSettings(GetSettingsFormat.STRING_SETTABLE);
            if (!current) return;
            var updates = {};
            var hasUpdate = false;
            if (current.hasOwnProperty("Channels")) {
                updates["Channels"] = "RGB + Alpha";
                hasUpdate = true;
            } else if (current.hasOwnProperty("\u30c1\u30e3\u30f3\u30cd\u30eb")) {
                updates["\u30c1\u30e3\u30f3\u30cd\u30eb"] = "RGB + \u30a2\u30eb\u30d5\u30a1";
                hasUpdate = true;
            }
            if (hasUpdate) {
                om.setSettings(updates);
            }
        } catch (e) {}
    }

    function padZero(num, width) {
        var s = String(num);
        while (s.length < width) s = "0" + s;
        return s;
    }

    function renderWithSaveFrameFallback(comp, tempDir, startFrame, endFrame) {
        var prevRes = null;
        var prevBpc = null;
        try {
            prevRes = comp.resolutionFactor;
            comp.resolutionFactor = [1, 1];
        } catch (e) {}

        try {
            prevBpc = app.project.bitsPerChannel;
            if (prevBpc !== 8) {
                app.project.bitsPerChannel = 8;
            }
        } catch (e2) {}

        try {
            var fd = comp.frameDuration;
            var count = endFrame - startFrame + 1;
            for (var i = 0; i < count; i++) {
                var frameIndex = startFrame + i;
                var t = frameIndex * fd;
                if (t >= comp.duration) {
                    t = Math.max(0, comp.duration - fd * 0.5);
                }
                var outFile = new File(tempDir + "/frame_" + padZero(i, 5) + ".png");
                comp.saveFrameToPng(t, outFile);
            }
        } finally {
            if (prevRes !== null) {
                try { comp.resolutionFactor = prevRes; } catch (e3) {}
            }
            if (prevBpc !== null && prevBpc !== 8) {
                try { app.project.bitsPerChannel = prevBpc; } catch (e4) {}
            }
        }
    }

    // ========================================================================
    // Public API (called via CSInterface.evalScript)
    // ========================================================================
    var api = {};

    api.getActiveCompInfo = function (includeTemplates, forcedCompId) {
        try {
            if (!app.project) {
                return toJSON({ ok: false, error: "\u30d7\u30ed\u30b8\u30a7\u30af\u30c8\u304c\u958b\u304b\u308c\u3066\u3044\u307e\u305b\u3093\u3002", allComps: [] });
            }

            var allComps = listAllComps();
            var liveComp = detectLiveSelectedComp();
            var liveCompId = liveComp ? liveComp.id : 0;
            if (liveComp) {
                globalObj.__SpriteAE_lastCompId = liveComp.id;
            }

            var comp = getTargetComp(forcedCompId ? Number(forcedCompId) : 0);
            var defaultDir = getDefaultOutputDir();

            if (!comp) {
                return toJSON({
                    ok: false,
                    error: allComps.length > 0
                        ? "\u30b3\u30f3\u30dd\u30b8\u30b7\u30e7\u30f3\u3092\u9078\u629e\u3057\u3066\u304f\u3060\u3055\u3044\uff08\u4e0b\u306e\u30d7\u30eb\u30c0\u30a6\u30f3\u304b\u3089\u3082\u9078\u629e\u3067\u304d\u307e\u3059\uff09\u3002"
                        : "\u30d7\u30ed\u30b8\u30a7\u30af\u30c8\u5185\u306b\u30b3\u30f3\u30dd\u30b8\u30b7\u30e7\u30f3\u304c\u898b\u3064\u304b\u308a\u307e\u305b\u3093\u3002",
                    allComps: allComps,
                    liveCompId: liveCompId,
                    defaultOutputDir: defaultDir
                });
            }

            var payload = {
                ok: true,
                comp: serializeComp(comp),
                allComps: allComps,
                liveCompId: liveCompId,
                defaultOutputDir: defaultDir
            };

            if (includeTemplates) {
                var templates = listOutputModuleTemplates(comp);
                var best = pickBestTemplate(templates);
                payload.templates = templates;
                payload.recommendedTemplate = best.name;
                payload.recommendedKind = best.kind;
            }

            return toJSON(payload);
        } catch (err) {
            return toJSON({ ok: false, error: "\u30b3\u30f3\u30dd\u30b8\u30b7\u30e7\u30f3\u60c5\u5831\u306e\u53d6\u5f97\u306b\u5931\u6557\u3057\u307e\u3057\u305f: " + err.toString(), allComps: [] });
        }
    };

    api.selectOutputFolder = function (encodedInitialPath) {
        try {
            var initialPath = safeDecode(encodedInitialPath);
            var startFolder = initialPath ? new Folder(initialPath) : new Folder(getDefaultOutputDir());
            if (!startFolder.exists) {
                startFolder = Folder.desktop;
            }
            var selected = startFolder.selectDlg("\u30b9\u30d7\u30e9\u30a4\u30c8\u30b7\u30fc\u30c8\u306e\u51fa\u529b\u5148\u30d5\u30a9\u30eb\u30c0\u3092\u9078\u629e");
            if (!selected) {
                return toJSON({ ok: false, canceled: true });
            }
            return toJSON({ ok: true, path: selected.fsName });
        } catch (err) {
            return toJSON({ ok: false, error: "\u30d5\u30a9\u30eb\u30c0\u9078\u629e\u30c0\u30a4\u30a2\u30ed\u30b0\u3092\u958b\u3051\u307e\u305b\u3093\u3067\u3057\u305f: " + err.toString() });
        }
    };

    api.renderCompFrames = function (compIdNum, encodedTempDir, startFrameNum, endFrameNum, wantTransparent, encodedTemplateName) {
        try {
            if (!app.project) {
                return toJSON({ ok: false, error: "\u30d7\u30ed\u30b8\u30a7\u30af\u30c8\u304c\u958b\u304b\u308c\u3066\u3044\u307e\u305b\u3093\u3002" });
            }
            var comp = getTargetComp(compIdNum ? Number(compIdNum) : 0);
            if (!comp) {
                return toJSON({ ok: false, error: "\u51fa\u529b\u5bfe\u8c61\u306e\u30b3\u30f3\u30dd\u30b8\u30b7\u30e7\u30f3\u304c\u898b\u3064\u304b\u308a\u307e\u305b\u3093\u3002" });
            }

            var tempDir = safeDecode(encodedTempDir);
            var requestedTemplate = safeDecode(encodedTemplateName);
            var folder = new Folder(tempDir);
            if (!folder.exists && !folder.create()) {
                return toJSON({ ok: false, error: "\u4e00\u6642\u4f5c\u696d\u30d5\u30a9\u30eb\u30c0\u3092\u4f5c\u6210\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f: " + tempDir });
            }

            var fd = comp.frameDuration;
            var totalFrames = Math.max(1, Math.round(comp.duration / fd));
            var startFrame = Math.floor(Number(startFrameNum));
            var endFrame = Math.floor(Number(endFrameNum));

            if (isNaN(startFrame) || startFrame < 0) startFrame = 0;
            if (isNaN(endFrame) || endFrame >= totalFrames) endFrame = totalFrames - 1;
            if (startFrame > endFrame) {
                return toJSON({ ok: false, error: "\u958b\u59cb\u30d5\u30ec\u30fc\u30e0\u306f\u7d42\u4e86\u30d5\u30ec\u30fc\u30e0\u4ee5\u4e0b\u3067\u3042\u308b\u5fc5\u8981\u304c\u3042\u308a\u307e\u3059\u3002" });
            }

            var frameCount = endFrame - startFrame + 1;

            if (requestedTemplate === "__SAVE_FRAME_FALLBACK__") {
                renderWithSaveFrameFallback(comp, folder.fsName, startFrame, endFrame);
                return toJSON({
                    ok: true,
                    compName: comp.name,
                    startFrame: startFrame,
                    endFrame: endFrame,
                    frameCount: frameCount,
                    templateUsed: "saveFrameToPng (\u7c21\u6613\u30e2\u30fc\u30c9)",
                    mode: "fallback",
                    warning: "\u7c21\u6613\u30e2\u30fc\u30c9\uff08saveFrameToPng\uff09\u3067\u66f8\u304d\u51fa\u3057\u307e\u3057\u305f\u3002\u900f\u904e\u30a8\u30c3\u30b8\u54c1\u8cea\u304c\u6c17\u306b\u306a\u308b\u5834\u5408\u306f PNG \u307e\u305f\u306f TIFF \u30a2\u30eb\u30d5\u30a1\u30c6\u30f3\u30d7\u30ec\u30fc\u30c8\u3092\u4f7f\u7528\u3057\u3066\u304f\u3060\u3055\u3044\u3002"
                });
            }

            var rq = app.project.renderQueue;
            var savedStates = [];
            for (var i = 1; i <= rq.numItems; i++) {
                var existing = rq.item(i);
                var st = existing.status;
                if (st === RQItemStatus.QUEUED || st === RQItemStatus.UNQUEUED) {
                    savedStates.push({ item: existing, render: existing.render });
                    try {
                        existing.render = false;
                    } catch (eState) {}
                }
            }

            var rqItem = null;
            var chosenTemplate = "";
            var chosenKind = "fallback";

            try {
                rqItem = rq.items.add(comp);
                tryApplyBestRenderSettings(rqItem);

                var spanStart = Math.max(0, startFrame * fd);
                var spanDuration = frameCount * fd;
                if (spanStart + spanDuration > comp.duration) {
                    spanDuration = Math.max(fd * 0.5, comp.duration - spanStart);
                }
                rqItem.timeSpanStart = spanStart;
                rqItem.timeSpanDuration = spanDuration;

                var om = rqItem.outputModule(1);
                var available = [];
                for (var tIdx = 0; tIdx < om.templates.length; tIdx++) {
                    if (!isHiddenTemplate(om.templates[tIdx])) {
                        available.push(String(om.templates[tIdx]));
                    }
                }

                if (requestedTemplate && requestedTemplate !== "__AUTO__") {
                    chosenTemplate = requestedTemplate;
                    var cls = classifyTemplate(requestedTemplate);
                    chosenKind = cls.kind === "other" ? "png" : cls.kind;
                } else {
                    var best = pickBestTemplate(available);
                    chosenTemplate = best.name;
                    chosenKind = best.kind;
                }

                if (chosenTemplate && (chosenKind === "png" || chosenKind === "tiff")) {
                    om.applyTemplate(chosenTemplate);
                    if (wantTransparent) {
                        tryEnsureAlphaChannel(om);
                    }
                    var ext = chosenKind === "tiff" ? "tif" : "png";
                    om.file = new File(folder.fsName + "/frame_[#####]." + ext);
                    rq.render();

                    return toJSON({
                        ok: true,
                        compName: comp.name,
                        startFrame: startFrame,
                        endFrame: endFrame,
                        frameCount: frameCount,
                        templateUsed: chosenTemplate,
                        mode: chosenKind,
                        warning: ""
                    });
                }
            } finally {
                if (rqItem) {
                    try { rqItem.remove(); } catch (eRem) {}
                }
                for (var rIdx = 0; rIdx < savedStates.length; rIdx++) {
                    try {
                        savedStates[rIdx].item.render = savedStates[rIdx].render;
                    } catch (eRest) {}
                }
            }

            renderWithSaveFrameFallback(comp, folder.fsName, startFrame, endFrame);
            return toJSON({
                ok: true,
                compName: comp.name,
                startFrame: startFrame,
                endFrame: endFrame,
                frameCount: frameCount,
                templateUsed: "saveFrameToPng (\u30d5\u30a9\u30fc\u30eb\u30d0\u30c3\u30af)",
                mode: "fallback",
                warning: "PNG / TIFF \u51fa\u529b\u30e2\u30b8\u30e5\u30fc\u30eb\u30c6\u30f3\u30d7\u30ec\u30fc\u30c8\u304c\u898b\u3064\u304b\u3089\u306a\u304b\u3063\u305f\u305f\u3081\u7c21\u6613\u66f8\u304d\u51fa\u3057\u3092\u4f7f\u7528\u3057\u307e\u3057\u305f\u3002\u900f\u904e\u54c1\u8cea\u5411\u4e0a\u306e\u305f\u3081\u300cTIFF \u30b7\u30fc\u30b1\u30f3\u30b9 (\u30a2\u30eb\u30d5\u30a1\u4ed8\u304d)\u300d\u307e\u305f\u306f\u300cPNG \u30b7\u30fc\u30b1\u30f3\u30b9\u300d\u30c6\u30f3\u30d7\u30ec\u30fc\u30c8\u306e\u4f5c\u6210\u3092\u304a\u3059\u3059\u3081\u3057\u307e\u3059\u3002"
            });
        } catch (err) {
            return toJSON({ ok: false, error: "\u30d5\u30ec\u30fc\u30e0\u66f8\u304d\u51fa\u3057\u4e2d\u306b\u30a8\u30e9\u30fc\u304c\u767a\u751f\u3057\u307e\u3057\u305f: " + err.toString() });
        }
    };

    globalObj.__SpriteAE = api;
})($.global);
