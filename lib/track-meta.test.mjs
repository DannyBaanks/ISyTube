import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanChannelName,
  parseTrackMetadata,
  cleanTrackName,
  buildFfmpegMetadataArgs,
  runWithConcurrency,
  normalizeSearchText,
  filterPlaylistEntries,
  formatTracksAsTxt,
  formatTracksAsCsv,
  buildExportFilename,
} from './track-meta.mjs';

test('cleanChannelName removes - Topic and VEVO suffixes', () => {
  assert.equal(cleanChannelName('Kensuke Ushio - Topic'), 'Kensuke Ushio');
  assert.equal(cleanChannelName('BadBunnyVEVO'), 'BadBunny');
  assert.equal(cleanChannelName('Rosalia Official'), 'Rosalia');
});

test('parseTrackMetadata splits Artist - Title and strips video noise', () => {
  const meta = parseTrackMetadata(
    'Daft Punk - Instant Crush (Official Video) ft. Julian Casablancas [HD]',
    'DaftPunkVEVO',
    'Random Access Memories',
  );
  assert.equal(meta.artist, 'Daft Punk');
  assert.equal(meta.title, 'Instant Crush ft. Julian Casablancas');
  assert.equal(meta.album, 'Random Access Memories');
  assert.equal(meta.cleanName, 'Daft Punk - Instant Crush ft. Julian Casablancas');
});

test('parseTrackMetadata uses cleaned channel when title has no artist prefix', () => {
  const meta = parseTrackMetadata(
    'HIS Heart (Official Audio) [dQw4w9WgXcQ]',
    'Kensuke Ushio - Topic',
    'Chainsaw Man OST',
  );
  assert.equal(meta.artist, 'Kensuke Ushio');
  assert.equal(meta.title, 'HIS Heart');
  assert.equal(meta.album, 'Chainsaw Man OST');
  assert.equal(meta.cleanName, 'Kensuke Ushio - HIS Heart');
  assert.equal(cleanTrackName('HIS Heart (Official Audio)', 'Kensuke Ushio - Topic'), 'Kensuke Ushio - HIS Heart');
});

test('parseTrackMetadata ignores generic placeholder playlist names as album', () => {
  const m1 = parseTrackMetadata('Song A', 'Artist A - Topic', 'Playlist de YouTube');
  assert.equal(m1.album, '');
  const m2 = parseTrackMetadata('Song A', 'Artist A - Topic', 'Resultados para “Song A”');
  assert.equal(m2.album, '');
});

test('buildFfmpegMetadataArgs produces clean MP4 atom flags and blanks comment/description', () => {
  const args = buildFfmpegMetadataArgs({
    title: 'Mónaco',
    artist: 'Bad Bunny',
    album: 'nadie sabe lo que va a pasar mañana',
  });
  assert.deepEqual(args, [
    '-metadata', 'title=Mónaco',
    '-metadata', 'artist=Bad Bunny',
    '-metadata', 'album_artist=Bad Bunny',
    '-metadata', 'album=nadie sabe lo que va a pasar mañana',
    '-metadata', 'comment=',
    '-metadata', 'description=',
    '-metadata', 'synopsis=',
  ]);
});

test('runWithConcurrency runs items in parallel up to concurrency limit', async () => {
  const items = [1, 2, 3, 4, 5, 6];
  let active = 0;
  let maxActive = 0;
  const processed = [];

  await runWithConcurrency(items, 3, async (item) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 15));
    processed.push(item);
    active--;
  });

  assert.equal(maxActive, 3);
  assert.equal(processed.length, 6);
  assert.deepEqual(processed.sort(), [1, 2, 3, 4, 5, 6]);
});

test('filterPlaylistEntries matches title or artist diacritic-insensitively and respects onlyMusic', () => {
  const sample = [
    {
      id: '1',
      title: 'Mónaco (Video Oficial)',
      cleanName: 'Bad Bunny - Mónaco',
      cleanArtist: 'Bad Bunny',
      channel: 'Bad Bunny',
      kind: { label: 'music' },
    },
    {
      id: '2',
      title: 'HIS Heart',
      cleanName: 'Kensuke Ushio - HIS Heart',
      cleanArtist: 'Kensuke Ushio',
      channel: 'Kensuke Ushio - Topic',
      kind: { label: 'music' },
    },
    {
      id: '3',
      title: 'Entrevista en estudio',
      cleanName: 'Bad Bunny - Entrevista en estudio',
      cleanArtist: 'Bad Bunny',
      channel: 'Podcast TV',
      kind: { label: 'video' },
    },
  ];

  assert.equal(normalizeSearchText('MÓNACO'), 'monaco');
  assert.deepEqual(
    filterPlaylistEntries(sample, { query: 'monaco' }).map((x) => x.id),
    ['1'],
  );
  assert.deepEqual(
    filterPlaylistEntries(sample, { query: 'kensuke' }).map((x) => x.id),
    ['2'],
  );
  assert.deepEqual(
    filterPlaylistEntries(sample, { query: 'bad bunny', onlyMusic: true }).map((x) => x.id),
    ['1'],
  );
});

test('formatTracksAsTxt and formatTracksAsCsv export selected track links and escaped metadata', () => {
  const tracks = [
    {
      index: 1,
      id: 'vid1',
      title: 'Bad Bunny - "Mónaco", Vol. 1',
      cleanName: 'Bad Bunny - "Mónaco", Vol. 1',
      cleanTitle: '"Mónaco", Vol. 1',
      cleanArtist: 'Bad Bunny',
      cleanAlbum: 'Sesión 2026',
      channel: 'Bad Bunny',
      duration: 267,
      url: 'https://www.youtube.com/watch?v=vid1',
    },
  ];

  const txt = formatTracksAsTxt(tracks, 'Sesión 2026');
  assert.ok(txt.includes('# ISyTube · Sesión 2026 (1 pista)'));
  assert.ok(txt.includes('Bad Bunny - "Mónaco", Vol. 1 | https://www.youtube.com/watch?v=vid1'));

  const csv = formatTracksAsCsv(tracks);
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], 'index,title,artist,album,channel,duration,url,id');
  assert.equal(
    lines[1],
    '1,"""Mónaco"", Vol. 1",Bad Bunny,Sesión 2026,Bad Bunny,267,https://www.youtube.com/watch?v=vid1,vid1',
  );
  assert.equal(buildExportFilename('Sesión: 2026 / Favoritas', 'csv'), 'Sesión 2026 Favoritas - seleccion.csv');
});
