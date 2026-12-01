import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createElevatorEntry,
  elevatorEntriesFromResponse,
  parseElevatorVisitDate,
    removeElevatorEntry,
    sortElevatorEntries,
} from '../src/osbb-elevator.js';

test('parseElevatorVisitDate accepts historical dates and rejects future or impossible days', () => {
  const today = new Date(2026, 11, 1, 9);
  assert.deepEqual(parseElevatorVisitDate('2026-11-30', today), new Date(2026, 10, 30));
  assert.deepEqual(parseElevatorVisitDate('2026-12-01', today), new Date(2026, 11, 1));
  assert.equal(parseElevatorVisitDate('2026-12-02', today), null);
  assert.equal(parseElevatorVisitDate('2026-02-29', today), null);
  assert.equal(parseElevatorVisitDate('2026-11-31', today), null);
});

test('elevatorEntriesFromResponse нормалізує серверний журнал', () => {
  assert.deepEqual(elevatorEntriesFromResponse([
    { id: 'e1', day: 4, text: '  Заміна кнопки  ', createdAt: null, createdBy: 'Диспетчер' },
    { id: 'e2', day: 40, text: 'Некоректний день' },
    { id: 'e3', day: 5, text: '' },
  ]), [{ id: 'e1', day: 4, text: 'Заміна кнопки', createdAt: '', createdBy: 'Диспетчер' }]);
  assert.deepEqual(elevatorEntriesFromResponse({}), []);
});

test('createElevatorEntry нормалізує запис ліфтера', () => {
    const entry = createElevatorEntry('7', '  Перевірив кабіну  ', 'Іван', {
        now: new Date('2026-08-03T08:15:00.000Z'),
        idSuffix: 'test',
    });

    assert.deepEqual(entry, {
        id: 'e1785744900000test',
        day: 7,
        text: 'Перевірив кабіну',
        createdAt: '2026-08-03T08:15:00.000Z',
        createdBy: 'Іван',
    });
});

test('createElevatorEntry відхиляє порожній опис і нормалізує день', () => {
    assert.equal(createElevatorEntry(2, '   ', 'Іван'), null);
    assert.equal(createElevatorEntry('invalid', 'Огляд', null, {
        now: new Date('2026-08-03T08:15:00.000Z'),
        idSuffix: 'test',
    })?.day, 1);
});

test('removeElevatorEntry не змінює вхідний масив', () => {
    const entries = [
        { id: 'first', day: 1, text: 'A' },
        { id: 'second', day: 2, text: 'B' },
    ];

    assert.deepEqual(removeElevatorEntry(entries, 'first'), [{ id: 'second', day: 2, text: 'B' }]);
    assert.equal(entries.length, 2);
});

test('sortElevatorEntries сортує копію записів за днем', () => {
    const entries = [
        { id: 'second', day: 12, text: 'B' },
        { id: 'first', day: 3, text: 'A' },
    ];

    assert.deepEqual(sortElevatorEntries(entries).map((entry) => entry.id), ['first', 'second']);
    assert.deepEqual(entries.map((entry) => entry.id), ['second', 'first']);
});

test('elevator boundary rejects oversized and attribute-breaking payloads', () => {
    assert.deepEqual(elevatorEntriesFromResponse([
        { id: '\" onclick=alert(1)', day: 1, text: 'Опис' },
        { id: 'safe-id', day: 2, text: '<img src=x onerror=alert(1)>', createdAt: 'not-a-date', createdBy: '  Диспетчер  ' },
        { id: 'too-long', day: 3, text: 'x'.repeat(1001) },
    ]), [{ id: 'safe-id', day: 2, text: '<img src=x onerror=alert(1)>', createdAt: '', createdBy: 'Диспетчер' }]);
    assert.equal(createElevatorEntry(1, 'x'.repeat(1001), 'Диспетчер'), null);
});
