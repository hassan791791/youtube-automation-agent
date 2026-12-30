const fs = require('fs').promises;
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { AITextService } = require('./ai-text-service');
const { Logger } = require('./logger');

const run = promisify(execFile);

function timestamp(value) {
  const parts = String(value || '').split(':');
  const seconds = Number((parts.pop() || '0').replace(',', '.'));
  return parts.reduce((total, part) => total * 60 + Number(part || 0), seconds);
}

function parseVtt(value) {
  const cues = [];
  const blocks = String(value || '').replace(/\r/g, '').split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const index = lines.findIndex(line => line.includes('-->'));
    if (index < 0) continue;
    const times = lines[index].split('-->');
    const start = timestamp(times[0].trim().split(' ')[0]);
    const end = timestamp(times[1].trim().split(' ')[0]);
    const text = lines.slice(index + 1).join(' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) cues.push({ start, end, text });
  }
  return cues;
}

function parseJson(value) {
  const raw = String(value || '').trim();
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first < 0 || last < first) throw new Error('AI segment response was not JSON');
  return JSON.parse(raw.slice(first, last + 1));
}

class SourceVideoResearchService {
  constructor(credentials, options = {}) {
    this.credentials = credentials;
    this.root = options.dataRoot || path.join(__dirname, '..', 'data');
    this.logger = options.logger || new Logger('SourceVideoResearch');
    this.ai = options.aiTextService || new AITextService(credentials.credentials || credentials || {}, { allowEnvFallback: credentials.allowEnvFallback });
    this.maxVideos = Math.max(1, Math.min(6, Number(process.env.SOURCE_VIDEO_MAX || 4)));
  }

  async discoverAndAnalyze(script) {
    const title = String(script.title || '').trim();
    if (!title) throw new Error('Script title is required for source research');
    if (!this.ai.isAvailable()) throw new Error('AI text provider is required for transcript analysis');
    if (typeof this.credentials.getYouTubeClient !== 'function') throw new Error('YouTube search credentials are unavailable');
    const youtube = this.credentials.getYouTubeClient();
    const queries = [title].concat((script.mainContent && script.mainContent.sections || []).map(x => x.title).filter(Boolean)).slice(0, 4);
    const found = new Map();

    for (const q of queries) {
      const response = await youtube.search.list({ part: 'snippet', q, type: 'video', videoLicense: 'creativeCommon', maxResults: 10, order: 'relevance', safeSearch: 'strict' });
      for (const item of response.data.items || []) {
        const id = item.id && item.id.videoId;
        if (id && !found.has(id)) found.set(id, { id, title: item.snippet.title, channel: item.snippet.channelTitle, url: 'https://www.youtube.com/watch?v=' + id });
      }
    }

    const ids = Array.from(found.keys()).slice(0, this.maxVideos);
    if (!ids.length) throw new Error('No Creative Commons YouTube sources found');
    const detailResponse = await youtube.videos.list({ part: 'contentDetails,status', id: ids.join(',') });
    const details = new Map((detailResponse.data.items || []).map(item => [item.id, item]));
    const dir = path.join(this.root, 'source-research', title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60));
    await fs.mkdir(dir, { recursive: true });
    const clips = [];

    for (const id of ids) {
      const source = found.get(id);
      const detail = details.get(id);
      if (!detail || detail.status.license !== 'creativeCommon') continue;
      try {
        const base = path.join(dir, id);
        await run(process.env.YT_DLP_PATH || 'yt-dlp', [
          '--no-playlist', '--no-warnings', '--write-subs', '--write-auto-subs',
          '--sub-langs', 'en.*,fa.*', '--sub-format', 'vtt', '--merge-output-format', 'mp4',
          '-o', base + '.%(ext)s', source.url
        ], { timeout: 1200000, maxBuffer: 8388608 });
        const files = await fs.readdir(dir);
        const video = files.find(name => name.startsWith(id + '.') && /\.(mp4|mkv|webm|mov)$/i.test(name));
        const subtitle = files.find(name => name.startsWith(id + '.') && /\.vtt$/i.test(name));
        if (!video || !subtitle) continue;
        const cues = parseVtt(await fs.readFile(path.join(dir, subtitle), 'utf8'));
        const transcript = cues.map(cue => '[' + cue.start.toFixed(2) + '-' + cue.end.toFixed(2) + '] ' + cue.text).join('\n');
        if (transcript.length < 120) continue;
        const prompt = 'Select up to two relevant 5-35 second excerpts for a documentary about ' + title + '. Source title: ' + source.title + '. Transcript with timestamps:\n' + transcript.slice(0, 16000) +
          '\nReturn JSON only: {"segments":[{"startSeconds":0,"endSeconds":10,"label":"...","reason":"...","transcriptExcerpt":"..."}]}. Use only supplied timestamps and words. Return an empty segments array if irrelevant.';
        const result = parseJson(await this.ai.generateText(prompt, { maxTokens: 1400, temperature: 0.1 }));
        const transcriptEnd = cues.length ? cues[cues.length - 1].end : 0;
        for (const segment of (result.segments || []).slice(0, 2)) {
          const start = Number(segment.startSeconds);
          const end = Number(segment.endSeconds);
          const excerpt = String(segment.transcriptExcerpt || '').trim().toLowerCase();
          const overlapsTranscript = cues.some(cue => cue.end > start && cue.start < end);
          const excerptGrounded = excerpt.length >= 12 && transcript.toLowerCase().includes(excerpt);
          if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start ||
              end - start < 5 || end - start > 35 || end > transcriptEnd + 0.5 ||
              !overlapsTranscript || !excerptGrounded) continue;
          clips.push({
            path: path.join(dir, video), startSeconds: start, endSeconds: end, duration: end - start,
            sourceUrl: source.url, sourceTitle: source.title, sourceChannel: source.channel,
            sourceLicense: 'Creative Commons', label: String(segment.label || source.title).slice(0, 180),
            analysis: String(segment.reason || '').slice(0, 1000),
            transcriptExcerpt: String(segment.transcriptExcerpt || '').slice(0, 1200)
          });
        }
      } catch (error) {
        this.logger.warn('Source ' + id + ' skipped: ' + error.message);
      }
    }
    if (!clips.length) throw new Error('No transcript-backed source clips passed relevance analysis. Check yt-dlp and subtitle availability.');
    return clips;
  }
}

module.exports = { SourceVideoResearchService, parseVtt };
