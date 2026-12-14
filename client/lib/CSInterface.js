/**
 * Lightweight Adobe CEP 12 compatible CSInterface wrapper.
 * Works directly with window.__adobe_cep__ provided by the CEP runtime.
 */
(function (global) {
    'use strict';

    var SystemPath = {
        USER_DATA: 'userData',
        COMMON_FILES: 'commonFiles',
        MY_DOCUMENTS: 'myDocuments',
        APPLICATION: 'application',
        EXTENSION: 'extension',
        HOST_APPLICATION: 'hostApplication'
    };

    var CSInterface = function () {
        this.hostEnvironment = null;
        try {
            if (global.__adobe_cep__ && typeof global.__adobe_cep__.getHostEnvironment === 'function') {
                this.hostEnvironment = JSON.parse(global.__adobe_cep__.getHostEnvironment());
            }
        } catch (e) {
            this.hostEnvironment = null;
        }
    };

    CSInterface.THEME_COLOR_CHANGED_EVENT = 'com.adobe.csxs.events.ThemeColorChanged';

    CSInterface.prototype.getHostEnvironment = function () {
        if (!this.hostEnvironment && global.__adobe_cep__) {
            try {
                this.hostEnvironment = JSON.parse(global.__adobe_cep__.getHostEnvironment());
            } catch (e) {
                return null;
            }
        }
        return this.hostEnvironment;
    };

    CSInterface.prototype.evalScript = function (script, callback) {
        if (callback === null || callback === undefined) {
            callback = function () {};
        }
        if (global.__adobe_cep__ && typeof global.__adobe_cep__.evalScript === 'function') {
            global.__adobe_cep__.evalScript(script, callback);
        } else {
            callback('EvalScript error.');
        }
    };

    CSInterface.prototype.getSystemPath = function (pathType) {
        if (!global.__adobe_cep__ || typeof global.__adobe_cep__.getSystemPath !== 'function') {
            return '';
        }
        var raw = global.__adobe_cep__.getSystemPath(pathType);
        if (!raw) return '';
        var p;
        try {
            p = decodeURI(raw);
        } catch (e) {
            p = String(raw);
        }
        var osVersion = this.getOSInformation();
        if (osVersion.indexOf('Windows') >= 0) {
            p = p.replace(/^file:\/\/\/?/i, '');
            // Handle accidental leading slash before drive letter e.g. /C:/Users/...
            if (/^\/[A-Za-z]:/.test(p)) {
                p = p.slice(1);
            }
        } else if (osVersion.indexOf('Mac') >= 0) {
            p = p.replace(/^file:\/\/(localhost)?/i, '');
        }
        return p;
    };

    CSInterface.prototype.getOSInformation = function () {
        var userAgent = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
        var platform = (typeof navigator !== 'undefined' && navigator.platform) || '';
        if (platform === 'Win32' || platform === 'Windows' || userAgent.indexOf('Windows') >= 0) {
            return 'Windows';
        }
        if (platform === 'MacIntel' || userAgent.indexOf('Mac') >= 0) {
            return 'Mac OS';
        }
        return 'Unknown Operation System';
    };

    CSInterface.prototype.addEventListener = function (type, listener, obj) {
        if (global.__adobe_cep__ && typeof global.__adobe_cep__.addEventListener === 'function') {
            global.__adobe_cep__.addEventListener(type, listener, obj);
        }
    };

    CSInterface.prototype.removeEventListener = function (type, listener, obj) {
        if (global.__adobe_cep__ && typeof global.__adobe_cep__.removeEventListener === 'function') {
            global.__adobe_cep__.removeEventListener(type, listener, obj);
        }
    };

    CSInterface.prototype.openURLInDefaultBrowser = function (url) {
        if (global.cep && global.cep.util && typeof global.cep.util.openURLInDefaultBrowser === 'function') {
            return global.cep.util.openURLInDefaultBrowser(url);
        }
        return null;
    };

    global.SystemPath = SystemPath;
    global.CSInterface = CSInterface;
})(typeof window !== 'undefined' ? window : globalThis);
