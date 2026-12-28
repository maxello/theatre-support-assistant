# Retrieval comparison, 2026-12-28T12:25:12.539Z

- Commit: 5b2fdd4
- FAQ index version: 4
- Embedding model: ollama/mxbai-embed-large, threshold 0.57
- Top k: 4

| Mode | recall@4 | MRR | Off-domain refused |
| --- | --- | --- | --- |
| fts | 13/27 (0.48) | 0.299 | 7/14 (0.50) |
| vector | 23/27 (0.85) | 0.796 | 12/14 (0.86) |
| hybrid | 25/27 (0.93) | 0.698 | 7/14 (0.50) |

## Calibration

- Calibrated threshold: 0.57
- H, the highest best similarity of the off-domain questions FTS refuses: 0.5626 (off-bar-1)
- L, the weakest counted pair: 0.5766; margin L - H: 0.0140
- Pairs hit: 23/27
- Off-domain refused: 12/14, of those FTS refuses 7/7
- Off-domain questions FTS finds (7): off-recipe-1, off-maths-1, off-wifi-1, off-photos-1, off-smoking-1, off-hotel-1, off-tours-1
- Off-domain questions FTS refuses (7): off-weather-1, off-airport-1, off-capital-1, off-bar-1, off-food-1, off-playbill-1, off-vouchers-1
