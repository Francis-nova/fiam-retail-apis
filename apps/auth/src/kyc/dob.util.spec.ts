import { normalizeDobToIso } from './dob.util';

it.each(['1995-03-08', '08-Mar-1995', '08/03/1995', '08-03-1995'])(
  'reads %s',
  (raw) => {
    expect(normalizeDobToIso(raw)).toBe('1995-03-08');
  },
);

it('never puts an unreadable date in the error, only its shape', () => {
  expect(() => normalizeDobToIso('8th March 1995')).toThrow('"9AA AAAAA 9999"');
});
