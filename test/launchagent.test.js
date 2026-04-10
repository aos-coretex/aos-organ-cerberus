import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const plistPath = join(__dirname, '..', 'launchagent', 'com.coretex.aos-organ.cerberus.plist');

describe('LaunchAgent plist', () => {
  const plistContent = readFileSync(plistPath, 'utf8');

  it('1. Plist file exists and begins with the XML declaration + <plist>', () => {
    assert.ok(plistContent.startsWith('<?xml'));
    assert.ok(plistContent.includes('<plist'));
    assert.ok(plistContent.includes('</plist>'));
  });

  it('2. Plist is well-formed XML with balanced dict tags', () => {
    const openDicts = (plistContent.match(/<dict>/g) || []).length;
    const closeDicts = (plistContent.match(/<\/dict>/g) || []).length;
    assert.equal(openDicts, closeDicts, 'unbalanced <dict> tags');
    assert.ok(openDicts >= 2, 'expected at least 2 dicts (outer + EnvironmentVariables)');
  });

  it('3. Plist contains all required keys and env vars', () => {
    // Label
    assert.ok(plistContent.includes('<key>Label</key>'));
    assert.ok(plistContent.includes('<string>com.coretex.aos-organ.cerberus</string>'));

    // ProgramArguments — targets the -rtime directory, not -src
    assert.ok(plistContent.includes('<key>ProgramArguments</key>'));
    assert.ok(plistContent.includes('AOS-organ-cerberus-rtime/server/index.js'));
    assert.ok(!plistContent.includes('AOS-organ-cerberus-src/server/index.js'));

    // Node binary (Apple Silicon Homebrew path)
    assert.ok(plistContent.includes('/opt/homebrew/bin/node'));

    // EnvironmentVariables: port, binding, keychain, spine, graph
    assert.ok(plistContent.includes('<key>CERBERUS_PORT</key>'));
    assert.ok(plistContent.includes('<string>4023</string>'));
    assert.ok(plistContent.includes('<key>CERBERUS_BINDING</key>'));
    assert.ok(plistContent.includes('<key>CERBERUS_KEYCHAIN_SERVICE</key>'));
    assert.ok(plistContent.includes('<string>com.coretex.cerberus</string>'));
    assert.ok(plistContent.includes('<key>SPINE_URL</key>'));
    assert.ok(plistContent.includes('<key>GRAPH_URL</key>'));

    // Lifecycle
    assert.ok(plistContent.includes('<key>RunAtLoad</key>'));
    assert.ok(plistContent.includes('<key>KeepAlive</key>'));

    // Log paths
    assert.ok(plistContent.includes('<key>StandardOutPath</key>'));
    assert.ok(plistContent.includes('<key>StandardErrorPath</key>'));
    assert.ok(plistContent.includes('cerberus-stdout.log'));
    assert.ok(plistContent.includes('cerberus-stderr.log'));
  });
});
