import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const SHOT = process.env.SHOT_DIR ?? '.'
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? undefined })
const page = await browser.newPage({ viewport: { width: 1480, height: 940 } })
const errors = []
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()))

const step = async (name, fn) => {
  try {
    await fn()
    console.log('OK  ', name)
  } catch (e) {
    console.log('FAIL', name, '—', e.message.split('\n')[0])
    await page.screenshot({ path: `${SHOT}/fail-${name.replace(/\W+/g, '_')}.png` })
    throw e
  }
}

await step('home lädt', async () => {
  await page.goto('http://127.0.0.1:8123/index.html')
  await page.waitForSelector('.home h1')
})
await page.screenshot({ path: `${SHOT}/01-home.png` })

await step('demo öffnen', async () => {
  await page.click('text=Demo öffnen')
  await page.waitForSelector('.toolbar .title')
})
await page.waitForTimeout(800)
await page.screenshot({ path: `${SHOT}/02-editor.png` })

await step('compiler ist grün', async () => {
  await page.waitForSelector('.validation-bar .ok')
})

await step('node anlegen: Annahme via Strukturpanel', async () => {
  const rows = page.locator('.block-row', { hasText: 'Annahmen' })
  await rows.first().locator('button').click()
  await page.waitForSelector('.modal')
  await page.fill('.modal input', 'Testannahme XYZ')
  await page.fill('.modal textarea >> nth=0', 'Inhalt der Annahme')
  await page.fill('.modal textarea >> nth=1', 'Weil Metastudien es stützen')
  await page.click('.modal button.primary')
  await page.waitForSelector('.modal', { state: 'detached' })
})

await step('adversarial: KI-Angriff auf Claim starten', async () => {
  await page.click('.mode-switch button:has-text("Adversarial")')
  await page.selectOption('.ai-zone select', { index: 1 })
  await page.click('button:has-text("⚔ Angriff")')
  await page.waitForSelector('.attack-card')
})
await page.screenshot({ path: `${SHOT}/03-attack.png` })

await step('offener Angriff blockiert den Compiler', async () => {
  await page.waitForSelector('.validation-bar .err')
})

const refinementReason = 'Geltung der Aussage anhand des Einwands konkretisiert.'
const saveRefinement = async (modal) => {
  const content = modal.locator('textarea').first()
  await content.fill(`${await content.inputValue()} Die Aussage gilt unter den Bedingungen des gewählten Geltungsbereichs.`)
  await modal.getByLabel('Änderungsbegründung').fill(refinementReason)
  await modal.getByRole('button', { name: 'Präzisierung speichern' }).click()
  await modal.waitFor({ state: 'detached' })
}

await step('alle Angriffe bearbeiten → Compiler wieder grün', async () => {
  const open = page.locator('.attack-card.open')
  const count = await open.count()
  for (let i = 0; i < count; i++) {
    const card = open.first()
    const defend = card.getByRole('button', { name: 'Verteidigen' })
    const refine = card.getByRole('button', { name: 'Präzisieren' })
    if (await defend.isEnabled()) {
      await defend.click()
    } else if (await refine.isEnabled()) {
      await refine.click()
      await saveRefinement(page.locator('.modal'))
      continue
    } else {
      await card.getByRole('button', { name: 'Aufgeben' }).click()
    }
    await card.locator('textarea').fill('Beantwortet im Test: Begründung folgt der Protokollregel.')
    await card.getByRole('button', { name: 'Antwort festhalten' }).click()
  }
  await page.waitForSelector('.validation-bar .ok')
})

await step('Präzisieren erfordert eine gespeicherte Claim-Änderung', async () => {
  const attackText = 'Die Voraussetzungen sollten in der Aussage selbst stehen.'
  await page.getByRole('button', { name: /Peer-Angriff erfassen/ }).click()
  const form = page.locator('.suggestion-card').filter({ hasText: 'Ziel-Claim' })
  await form.locator('select').first().selectOption({ index: 1 })
  await form.locator('textarea').fill(attackText)
  await form.getByRole('button', { name: 'Angriff erfassen' }).click()
  const card = page.locator('.attack-card').filter({ hasText: attackText })
  const submit = page.getByRole('button', { name: 'Einreichen' })
  const refine = card.getByRole('button', { name: 'Präzisieren' })
  const modal = page.locator('.modal')

  await refine.click()
  await modal.getByRole('button', { name: 'Abbrechen' }).click()
  assert.equal(await submit.isEnabled(), false)
  assert.equal(await card.locator('textarea').count(), 0)

  await refine.click()
  const content = modal.locator('textarea').first()
  await content.fill(`${await content.inputValue()} `)
  await modal.getByLabel('Änderungsbegründung').fill(refinementReason)
  await modal.getByRole('button', { name: 'Präzisierung speichern' }).click()
  await modal.getByText('Ändere die Aussage', { exact: false }).waitFor()
  assert.equal(await submit.isEnabled(), false)

  await saveRefinement(modal)
  await card.locator('div').filter({ hasText: refinementReason }).last().waitFor()
  await page.waitForSelector('.validation-bar .ok')
  await page.waitForFunction(({ attackText, refinementReason }) => {
    const key = Object.keys(localStorage).find((key) => key.startsWith('bp:'))
    if (!key) return false
    const blueprint = JSON.parse(localStorage.getItem(key))
    const attack = blueprint.graph.attacks.find((attack) => attack.attackText === attackText)
    const revision = blueprint.deltaLog.find((entry) => entry.id === attack?.responseRevisionId)
    return attack?.responseState === 'responded' && attack.responseAction === 'refine' &&
      revision?.changeType === 'edit_node' && revision.targetIds.includes(attack.targetClaimId) && revision.reason === refinementReason
  }, { attackText, refinementReason })
})

await step('commit snapshot', async () => {
  await page.click('.toolbar button:has-text("Commit")')
  await page.fill('.modal textarea', 'Erste Revision nach Angriffsabwehr')
  await page.click('.modal button.primary')
  await page.waitForSelector('.modal', { state: 'detached' })
  await page.waitForSelector('.toolbar button:has-text("Snapshots (1)")')
})

await step('einreichen (draft → in_review)', async () => {
  await page.click('.toolbar button:has-text("Einreichen")')
  await page.fill('.modal textarea', 'Bereit für Review')
  await page.click('.modal button.primary')
  await page.waitForSelector('.status-chip.in_review')
})
await page.screenshot({ path: `${SHOT}/04-submitted.png` })

await step('Δ-log hat einträge', async () => {
  const count = await page.locator('.delta-entry').count()
  if (count < 4) throw new Error('zu wenige Δ-Einträge: ' + count)
})

await step('zurück zur übersicht, blueprint persistiert', async () => {
  await page.click('.toolbar button[title="Zur Übersicht"]')
  await page.waitForSelector('.bp-card')
})
await page.screenshot({ path: `${SHOT}/05-home-list.png` })

console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'no page errors')
await browser.close()
