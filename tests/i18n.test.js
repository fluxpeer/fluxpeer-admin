import test from 'node:test'
import assert from 'node:assert/strict'
import { LANGS, messages, isRtl, t } from '../src/i18n.js'

test('all 12 languages cover every English key with non-empty values', () => {
  assert.equal(LANGS.length, 12)
  const enKeys = Object.keys(messages.en)
  assert.ok(enKeys.length >= 100)
  for (const { code } of LANGS) {
    assert.ok(messages[code], `missing language table ${code}`)
    for (const key of enKeys) {
      const val = t(code, key)
      assert.equal(typeof val, 'string')
      assert.ok(val.trim().length > 0, `empty translation for ${code}.${key}`)
    }
  }
  assert.equal(isRtl('ar'), true)
  assert.equal(isRtl('ka'), false)
  assert.equal(isRtl('en'), false)
})
