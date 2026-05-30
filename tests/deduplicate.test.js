const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const utilsPath = path.join(__dirname, '..', 'utils', 'utils.js');
const code = `${fs.readFileSync(utilsPath, 'utf8')}\n;XhsUtils;`;
const XhsUtils = vm.runInNewContext(code, {
  console,
  URL,
  location: { href: 'https://www.xiaohongshu.com/search_result' }
});

function testTrustedNoteMergesVariants() {
  const videos = XhsUtils.deduplicateVideos([
    {
      url: 'https://sns-video.xhscdn.com/stream/a.m3u8?trace=1',
      noteId: '66aa66aa66aa66aa66aa66aa',
      noteIdTrusted: true,
      source: 'network'
    },
    {
      url: 'https://sns-video.xhscdn.com/stream/a.mp4?trace=2',
      noteId: '66aa66aa66aa66aa66aa66aa',
      noteIdTrusted: true,
      source: 'page-api',
      title: '正确标题',
      cover: 'https://sns-webpic.xhscdn.com/cover-a.jpg'
    }
  ]);

  assert.strictEqual(videos.length, 1);
  assert.strictEqual(videos[0].title, '正确标题');
  assert.ok(videos[0].cover.includes('cover-a'));
  assert.ok(videos[0].url.includes('.mp4'));
}

function testUntrustedNoteDoesNotMergeDifferentVideos() {
  const videos = XhsUtils.deduplicateVideos([
    {
      url: 'https://sns-video.xhscdn.com/stream/one.mp4',
      noteId: 'container-1',
      noteIdTrusted: false,
      source: 'page-api',
      cover: 'https://sns-webpic.xhscdn.com/one.jpg'
    },
    {
      url: 'https://sns-video.xhscdn.com/stream/two.mp4',
      noteId: 'container-1',
      noteIdTrusted: false,
      source: 'page-api',
      cover: 'https://sns-webpic.xhscdn.com/two.jpg'
    }
  ]);

  assert.strictEqual(videos.length, 2);
  assert.strictEqual(new Set(videos.map((video) => video.cover)).size, 2);
}

function testSameUrlKeepsRicherMetadata() {
  const videos = XhsUtils.deduplicateVideos([
    {
      url: 'https://sns-video.xhscdn.com/stream/same.mp4?trace=1',
      source: 'performance'
    },
    {
      url: 'https://sns-video.xhscdn.com/stream/same.mp4?trace=2',
      source: 'page-api',
      title: '补全标题',
      cover: 'https://sns-webpic.xhscdn.com/same.jpg'
    }
  ]);

  assert.strictEqual(videos.length, 1);
  assert.strictEqual(videos[0].title, '补全标题');
  assert.ok(videos[0].cover.includes('same.jpg'));
}

testTrustedNoteMergesVariants();
testUntrustedNoteDoesNotMergeDifferentVideos();
testSameUrlKeepsRicherMetadata();

console.log('deduplicate tests ok');
