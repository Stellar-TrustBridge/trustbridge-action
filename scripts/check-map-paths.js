const fs = require('fs');
const path = require('path');

const WEBPACK_RUNTIME_SOURCES = new Set([
  '../webpack/runtime/compat',
  '../webpack/startup',
]);

function sourceMapErrors(map, fileName) {
  const errors = [];
  if (!map || typeof map !== 'object') {
    errors.push(`${fileName}: source map must be an object`);
    return errors;
  }
  if (map.version !== 3) {
    errors.push(`${fileName}: source map version must be 3`);
  }
  const sources = Array.isArray(map.sources) ? map.sources : [];
  const sourceRoot = typeof map.sourceRoot === 'string' ? map.sourceRoot : '';
  const isVendor = /vendor/i.test(fileName);
  let hasApplicationSource = false;
  sources.forEach((source, index) => {
    if (typeof source !== 'string' || source.length === 0) {
      errors.push(`${fileName} sources[${index}]: source must be a non-empty string`);
      return;
    }
    if (WEBPACK_RUNTIME_SOURCES.has(source)) {
      return;
    }
    if (source.includes('\\')) {
      errors.push(`${fileName} sources[${index}]: source must use POSIX separators`);
      return;
    }
    if (/^[A-Za-z]:/.test(source)) {
      errors.push(`${fileName} sources[${index}]: source must not contain a drive letter`);
      return;
    }
    if (/^file:\/\//.test(source)) {
      errors.push(`${fileName} sources[${index}]: source must not be a file URL`);
      return;
    }
    if (source.startsWith('/')) {
      errors.push(`${fileName} sources[${index}]: source must not be absolute`);
      return;
    }
    if (source.startsWith('./')) {
      errors.push(`${fileName} sources[${index}]: source must be repo-relative`);
      return;
    }
    if (source.startsWith('../')) {
      errors.push(`${fileName} sources[${index}]: source escapes the repo root`);
      return;
    }
    const resolved = path.posix.normalize(sourceRoot ? path.posix.join(sourceRoot, source) : source);
    if (resolved.startsWith('../') || resolved === '..') {
      errors.push(`${fileName} sources[${index}]: source escapes the repo root`);
      return;
    }
    if (resolved.startsWith('src/')) {
      hasApplicationSource = true;
    }
  });
  if (!isVendor && !hasApplicationSource) {
    errors.push(`${fileName}: sources must point at src/`);
  }
  return errors;
}

function checkMapPaths(directory) {
  if (!fs.existsSync(directory)) {
    throw new Error(`dist directory is missing: ${directory}`);
  }
  const entries = fs.readdirSync(directory).filter((entry) => entry.endsWith('.map'));
  if (entries.length === 0) {
    throw new Error(`no source maps found in ${directory}`);
  }
  const errors = [];
  for (const entry of entries) {
    const filePath = path.join(directory, entry);
    let map;
    try {
      map = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
      errors.push(`${entry}: invalid JSON (${error.message})`);
      continue;
    }
    errors.push(...sourceMapErrors(map, entry));
  }
  if (errors.length > 0) {
    throw new Error(errors.join('\n'));
  }
  return entries.length;
}

module.exports = { checkMapPaths, sourceMapErrors, WEBPACK_RUNTIME_SOURCES };
