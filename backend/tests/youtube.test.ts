import test from "node:test";
import assert from "node:assert/strict";
import { youtubeId } from "../src/services/youtube.js";

test("YouTube import extracts one ID and drops tracking, start and playlist parameters",()=>{
  for(const url of [
    "https://youtu.be/ac7KhViaVqc?si=abc",
    "https://www.youtube.com/watch?v=ac7KhViaVqc&t=20&list=PLabc",
    "https://m.youtube.com/shorts/ac7KhViaVqc",
    "https://music.youtube.com/watch?v=ac7KhViaVqc",
    "https://youtube.com/live/ac7KhViaVqc",
  ]) assert.equal(youtubeId(url),"ac7KhViaVqc");
});

test("YouTube imports reject invalid hosts, schemes, ids and non-video links",()=>{
  for(const url of [
    "file:///test","https://youtube.com.example.org/watch?v=ac7KhViaVqc",
    "https://youtube.com@localhost/watch?v=ac7KhViaVqc",
    "https://www.youtube.com/playlist?list=PL123",
    "https://youtu.be/ac7KhViaVqc/extra","https://youtu.be/1234",
    "https://youtube.com/watch?v=ac7KhViaVqc%20--help",
  ]) assert.equal(youtubeId(url),null);
});
