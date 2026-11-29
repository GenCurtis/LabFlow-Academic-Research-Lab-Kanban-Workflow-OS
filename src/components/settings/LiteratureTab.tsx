'use client';

import React, { useMemo, useState } from 'react';
import { useLabFlow } from '@/context/LabFlowContext';
import type { LiteratureItem } from '@/types';
import { literatureCitation, normalizeDoi } from '@/utils/literature';
import { parseBibtex } from '@/utils/bibtex';
import { BookOpen, ExternalLink, Plus, Search, Sparkles, Trash2, Upload, X } from 'lucide-react';

interface LiteratureDraft {
  title: string;
  authors: string;
  year: string;
  venue: string;
  doi: string;
  url: string;
  tags: string;
  notes: string;
  projectId: string;
}

const EMPTY_DRAFT: LiteratureDraft = {
  title: '',
  authors: '',
  year: '',
  venue: '',
  doi: '',
  url: '',
  tags: '',
  notes: '',
  projectId: '',
};

function toDraft(item: LiteratureItem): LiteratureDraft {
  return {
    title: item.title,
    authors: item.authors,
    year: item.year ? String(item.year) : '',
    venue: item.venue || '',
    doi: item.doi || '',
    url: item.url || '',
    tags: item.tags.join(', '),
    notes: item.notes || '',
    projectId: item.projectId || '',
  };
}

export const LiteratureTab: React.FC = () => {
  const {
    literatureItems,
    projects,
    currentUserId,
    addLiteratureItem,
    updateLiteratureItem,
    deleteLiteratureItem,
    language,
    addToast,
  } = useLabFlow();
  const isZh = language === 'zh';
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [draft, setDraft] = useState<LiteratureDraft>(EMPTY_DRAFT);
  const [showBibtex, setShowBibtex] = useState(false);
  const [bibtexText, setBibtexText] = useState('');
  const [doiLoading, setDoiLoading] = useState(false);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return literatureItems;
    return literatureItems.filter((item) =>
      [item.title, item.authors, item.venue, item.doi, item.notes, item.tags.join(' ')]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle))
    );
  }, [literatureItems, query]);

  const resetForm = () => {
    setDraft(EMPTY_DRAFT);
    setEditingId(null);
    setIsAdding(false);
  };

  const save = () => {
    const title = draft.title.trim();
    if (!title) return;
    const now = new Date().toISOString();
    const fields = {
      title,
      authors: draft.authors.trim(),
      year: Number(draft.year) || undefined,
      venue: draft.venue.trim() || undefined,
      doi: normalizeDoi(draft.doi),
      url: draft.url.trim() || undefined,
      tags: draft.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean)
        .slice(0, 12),
      notes: draft.notes.trim() || undefined,
      projectId: draft.projectId || undefined,
      updatedAt: now,
    };
    if (editingId) {
      updateLiteratureItem(editingId, fields);
    } else {
      const item: LiteratureItem = {
        id: `lit-${Date.now()}`,
        ...fields,
        addedById: currentUserId,
        createdAt: now,
      };
      addLiteratureItem(item);
    }
    resetForm();
  };

  const edit = (item: LiteratureItem) => {
    setEditingId(item.id);
    setIsAdding(false);
    setDraft(toDraft(item));
  };

  const importBibtex = () => {
    const entries = parseBibtex(bibtexText);
    if (entries.length === 0) {
      addToast(isZh ? '未解析到条目' : 'No BibTeX entries found', '', 'warning');
      return;
    }
    const now = new Date().toISOString();
    entries.forEach((entry, index) => {
      addLiteratureItem({
        id: `lit-${Date.now()}-${index}`,
        title: entry.title,
        authors: entry.authors,
        year: entry.year,
        venue: entry.venue,
        doi: normalizeDoi(entry.doi),
        url: entry.url,
        tags: entry.keywords.slice(0, 12),
        notes: entry.abstract,
        addedById: currentUserId,
        createdAt: now,
        updatedAt: now,
      });
    });
    setBibtexText('');
    setShowBibtex(false);
    addToast(
      isZh ? `已导入 ${entries.length} 篇文献` : `Imported ${entries.length} papers`,
      '',
      'success'
    );
  };

  const fetchDoi = async () => {
    const doi = normalizeDoi(draft.doi);
    if (!doi || doiLoading) return;
    setDoiLoading(true);
    try {
      const res = await fetch(`/api/literature/doi?doi=${encodeURIComponent(doi)}`);
      const body = (await res.json().catch(() => ({}))) as {
        metadata?: {
          title?: string;
          authors?: string;
          year?: number;
          venue?: string;
          doi?: string;
          url?: string;
        };
        error?: string;
      };
      if (!res.ok || !body.metadata) {
        addToast(
          isZh ? 'DOI 抓取失败' : 'DOI lookup failed',
          body.error || '',
          'warning'
        );
        return;
      }
      setDraft((prev) => ({
        ...prev,
        title: body.metadata?.title || prev.title,
        authors: body.metadata?.authors || prev.authors,
        year: body.metadata?.year ? String(body.metadata.year) : prev.year,
        venue: body.metadata?.venue || prev.venue,
        doi: body.metadata?.doi || prev.doi,
        url: body.metadata?.url || prev.url,
      }));
    } catch {
      addToast(isZh ? 'DOI 抓取失败' : 'DOI lookup failed', '', 'warning');
    } finally {
      setDoiLoading(false);
    }
  };

  const formOpen = isAdding || Boolean(editingId);

  return (
    <div className="space-y-4 animate-in fade-in duration-150">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {isZh ? '文献库' : 'Literature Library'} ({literatureItems.length})
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {isZh
              ? '链接优先：标题/作者/DOI/venue 与项目关联，不做 PDF 阅读器或引用编辑器。'
              : 'Link-first: title/authors/DOI/venue linked to projects; not a PDF reader or citation editor.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowBibtex((prev) => !prev)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold"
          >
            <Upload className="w-3.5 h-3.5" />
            BibTeX
          </button>
          <button
            type="button"
            onClick={() => {
              if (formOpen) resetForm();
              else {
                setDraft(EMPTY_DRAFT);
                setIsAdding(true);
              }
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
          >
            {formOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            {formOpen ? (isZh ? '取消' : 'Cancel') : isZh ? '添加文献' : 'Add paper'}
          </button>
        </div>
      </div>

      {showBibtex && (
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
          <textarea
            value={bibtexText}
            onChange={(event) => setBibtexText(event.target.value)}
            rows={6}
            placeholder={'@article{key,\n  title = {…},\n  author = {…},\n  year = {2026}\n}'}
            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono"
          />
          <button
            type="button"
            onClick={importBibtex}
            disabled={!bibtexText.trim()}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold"
          >
            {isZh ? '解析并导入' : 'Parse and import'}
          </button>
        </div>
      )}

      <div className="relative">
        <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={isZh ? '搜索标题、作者、DOI、标签…' : 'Search title, authors, DOI, tags…'}
          className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs focus:outline-none focus:border-indigo-500"
        />
      </div>

      {formOpen && (
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              value={draft.title}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              placeholder={isZh ? '标题 *' : 'Title *'}
              className="sm:col-span-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs"
            />
            <input
              value={draft.authors}
              onChange={(event) => setDraft({ ...draft, authors: event.target.value })}
              placeholder={isZh ? '作者（分号分隔）' : 'Authors (semicolon-separated)'}
              className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs"
            />
            <input
              value={draft.year}
              onChange={(event) => setDraft({ ...draft, year: event.target.value })}
              placeholder={isZh ? '年份' : 'Year'}
              inputMode="numeric"
              className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs"
            />
            <input
              value={draft.venue}
              onChange={(event) => setDraft({ ...draft, venue: event.target.value })}
              placeholder={isZh ? '期刊/会议' : 'Venue'}
              className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs"
            />
            <div className="flex items-center gap-1.5">
              <input
                value={draft.doi}
                onChange={(event) => setDraft({ ...draft, doi: event.target.value })}
                placeholder="DOI (10.xxxx/…)"
                className="min-w-0 flex-1 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={() => void fetchDoi()}
                disabled={!draft.doi.trim() || doiLoading}
                className="px-2 py-1.5 rounded-lg bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold disabled:opacity-50"
                title={isZh ? '从 Crossref 抓取元数据' : 'Fetch metadata from Crossref'}
              >
                <Sparkles className="w-3.5 h-3.5" />
              </button>
            </div>
            <input
              value={draft.url}
              onChange={(event) => setDraft({ ...draft, url: event.target.value })}
              placeholder="https://…"
              className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs"
            />
            <input
              value={draft.tags}
              onChange={(event) => setDraft({ ...draft, tags: event.target.value })}
              placeholder={isZh ? '标签（逗号分隔）' : 'Tags (comma-separated)'}
              className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs"
            />
            <select
              value={draft.projectId}
              onChange={(event) => setDraft({ ...draft, projectId: event.target.value })}
              className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs"
            >
              <option value="">{isZh ? '不关联项目' : 'No project link'}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
            <textarea
              value={draft.notes}
              onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
              placeholder={isZh ? '笔记（可选）' : 'Notes (optional)'}
              rows={2}
              className="sm:col-span-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs"
            />
          </div>
          <button
            type="button"
            onClick={save}
            disabled={!draft.title.trim()}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold"
          >
            {editingId ? (isZh ? '保存修改' : 'Save changes') : isZh ? '加入文献库' : 'Add to library'}
          </button>
        </div>
      )}

      <div className="space-y-2">
        {filtered.map((item) => {
          const project = projects.find((value) => value.id === item.projectId);
          return (
            <div
              key={item.id}
              className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {item.title}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {[item.authors, item.year, item.venue].filter(Boolean).join(' · ')}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                    {project && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-700 dark:text-indigo-300">
                        {project.title}
                      </span>
                    )}
                    {item.tags.map((tag) => (
                      <span
                        key={tag}
                        className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                  {item.notes && (
                    <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">{item.notes}</p>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {item.doi && (
                    <a
                      href={`https://doi.org/${item.doi}`}
                      target="_blank"
                      rel="noreferrer"
                      className="p-1 rounded text-slate-400 hover:text-indigo-600"
                      title="DOI"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                  {item.url && (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className="p-1 rounded text-slate-400 hover:text-indigo-600"
                      title="URL"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => edit(item)}
                    className="px-1.5 py-1 rounded text-[11px] text-slate-500 hover:text-indigo-600"
                  >
                    {isZh ? '编辑' : 'Edit'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirm(isZh ? `移除「${item.title}」？` : `Remove "${item.title}"?`)) {
                        deleteLiteratureItem(item.id);
                      }
                    }}
                    className="p-1 rounded text-slate-400 hover:text-rose-600"
                    title={isZh ? '移除' : 'Remove'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(literatureCitation(item))}
                className="mt-1 text-[10px] text-slate-400 hover:text-indigo-600"
              >
                {isZh ? '复制引用' : 'Copy citation'}
              </button>
            </div>
          );
        })}
        {filtered.length === 0 && (
          <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-300 dark:border-slate-700 rounded-xl">
            {isZh ? '暂无文献。先添加一篇，或换个搜索词。' : 'No literature yet. Add a paper or change the search.'}
          </div>
        )}
      </div>
    </div>
  );
};
