import test from "node:test";
import assert from "node:assert/strict";

import { fetchBinary, MAX_VIDEO_BYTES } from "../shared/collect-core.js";
import { VIDEO_MAX_BYTES } from "../shared/video-draft.js";
import { collectPage } from "./collect-page.js";

const MB = 1024 * 1024;

test("素材库视频下载和视频草稿使用同一个 2GB 上限", async () => {
  assert.equal(MAX_VIDEO_BYTES, 2 * 1024 * MB);
  assert.equal(VIDEO_MAX_BYTES, MAX_VIDEO_BYTES);

  const previousFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(new Blob(["video"]), {
      status: 200,
      headers: {
        "content-type": "video/mp4",
        "content-length": String(100 * MB)
      }
    });
    const hit = await fetchBinary(["https://video.example.test/clip.mp4"], {
      maxBytes: MAX_VIDEO_BYTES,
      cache: "no-store"
    });
    assert.equal(await hit.blob.text(), "video");
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("素材库仍会拒绝超过 2GB 的视频", async () => {
  const previousFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(new Blob(["too large"]), {
      status: 200,
      headers: {
        "content-type": "video/mp4",
        "content-length": String(MAX_VIDEO_BYTES + 1)
      }
    });
    await assert.rejects(
      fetchBinary(["https://video.example.test/too-large.mp4"], { maxBytes: MAX_VIDEO_BYTES }),
      (error) => error?.tooLarge === true && error.bytes === MAX_VIDEO_BYTES + 1
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("YouTube 超过 80MB 仍会选择可合成的视频流", async () => {
  const videoSize = 100 * MB;
  const audioSize = 10 * MB;
  const result = await collectPage(
    "https://www.youtube.com/watch?v=video123",
    "<html><head><title>YouTube</title></head><body></body></html>",
    "https://www.youtube.com/watch?v=video123",
    (window) => {
      window.ytInitialPlayerResponse = {
        videoDetails: {
          videoId: "video123",
          title: "测试视频",
          author: "测试作者",
          shortDescription: "视频简介",
          lengthSeconds: "60",
          thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/video123/hqdefault.jpg" }] }
        },
        microformat: { playerMicroformatRenderer: {} }
      };
      window.fetch = async () => ({
        json: async () => ({
          playabilityStatus: { status: "OK" },
          streamingData: {
            adaptiveFormats: [
              {
                url: "https://video.example.test/video.mp4",
                mimeType: 'video/mp4; codecs="avc1.64001f"',
                height: 720,
                bitrate: 1000000,
                contentLength: String(videoSize)
              },
              {
                url: "https://video.example.test/audio.mp4",
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 128000,
                contentLength: String(audioSize)
              }
            ],
            formats: []
          }
        })
      });
    }
  );

  assert.equal(result.ok, true);
  assert.equal(result.videos.length, 1);
  assert.equal(result.videos[0].parts.video.size, videoSize);
  assert.equal(result.videos[0].parts.audio.size, audioSize);
  assert.equal(result.videos[0].note, "");
});
