import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseCardList } from '../src/main/collectionList.ts'

const read = (text: string) => parseCardList(text).map((l) => [l.quantity, l.name, l.set, l.collectorNumber, l.variant])

test('plain and Moxfield-style lines', () => {
  assert.deepEqual(read('4 Forest\n1x Sol Ring\n1 Arcane Signet (CMM) 367 *F*'), [
    [4, 'Forest', null, null, null], [1, 'Sol Ring', null, null, null], [1, 'Arcane Signet', 'cmm', '367', 'foil']
  ])
})

test('section headers and blank lines are not cards', () => {
  assert.deepEqual(read('Commander\n1 Krenko, Mob Boss\n\nDeck\n30 Mountain').map((r) => r[1]), ['Krenko, Mob Boss', 'Mountain'])
})

test('CSV columns are found by name', () => {
  const [row] = read('Count,Name,Edition,Foil\n2,"Krenko, Mob Boss",dds,foil')
  assert.deepEqual([row[0], row[1], row[4]], [2, 'Krenko, Mob Boss', 'foil'])
})
