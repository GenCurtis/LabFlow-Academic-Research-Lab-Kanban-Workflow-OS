import { describe, expect, it } from 'vitest';
import { parseBibtex } from '@/utils/bibtex';
import { isValidDoi, mapCrossrefWork } from '@/utils/doi';

const sampleBib = `
@comment{ignore me}
@article{doe2026,
  title = {Digital {Servitization} and Subscription Dynamics},
  author = {Doe, Jane and Smith, John},
  journal = {Management Science},
  year = {2026},
  doi = {https://doi.org/10.1287/mnsc.2026.1},
  keywords = {servitization; econometrics},
  abstract = {A study of {nested} braces.}
}
@inproceedings{lee2025,
  title = "Causal Inference for Lab Experiments",
  author = "Lee, Ada",
  booktitle = "NeurIPS",
  year = 2025
}
`;

describe('BibTeX and DOI import', () => {
  it('parses entries, nested braces, authors and fields', () => {
    const entries = parseBibtex(sampleBib);
    expect(entries).toHaveLength(2);
    expect(entries[0].title).toBe('Digital Servitization and Subscription Dynamics');
    expect(entries[0].authors).toBe('Jane Doe; John Smith');
    expect(entries[0].venue).toBe('Management Science');
    expect(entries[0].year).toBe(2026);
    expect(entries[0].doi).toBe('https://doi.org/10.1287/mnsc.2026.1');
    expect(entries[0].keywords).toEqual(['servitization', 'econometrics']);
    expect(entries[1].venue).toBe('NeurIPS');
  });

  it('maps Crossref metadata and validates DOI syntax', () => {
    const metadata = mapCrossrefWork({
      message: {
        title: ['A Crossref Paper'],
        author: [
          { given: 'Jane', family: 'Doe' },
          { given: 'John', family: 'Smith' },
        ],
        'published-print': { 'date-parts': [[2024, 5, 1]] },
        'container-title': ['Nature'],
        DOI: '10.1000/ABC',
        URL: 'https://doi.org/10.1000/ABC',
      },
    });
    expect(metadata).toEqual({
      title: 'A Crossref Paper',
      authors: 'Jane Doe; John Smith',
      year: 2024,
      venue: 'Nature',
      doi: '10.1000/ABC',
      url: 'https://doi.org/10.1000/ABC',
    });
    expect(isValidDoi('10.1000/ABC')).toBe(true);
    expect(isValidDoi('not-a-doi')).toBe(false);
    expect(mapCrossrefWork({ message: {} })).toBeNull();
  });
});
