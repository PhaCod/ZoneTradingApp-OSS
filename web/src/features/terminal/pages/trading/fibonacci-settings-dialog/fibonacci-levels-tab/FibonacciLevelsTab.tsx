import { Plus } from 'lucide-react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  fibDrawingPrice,
  makeFibLevels,
  MAX_FIB_LEVELS,
  parseFibRatios,
} from '../../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import { createUuid } from '../../../../lib/createUuid.ts';
import { cn } from '../../../../lib/utils.ts';
import { DRAWING_CONTROL as CHART_CONTROL } from '../../drawing-settings-controls/styles.ts';
import { LevelRows } from '../level-rows/LevelRows.tsx';
import { inputClass } from '../styles.ts';
import type { Props } from './types.ts';

export function FibonacciLevelsTab({
  text,
  search,
  setSearch,
  config,
  settings,
  add,
  drawing,
  price,
  expanded,
  setExpanded,
  levelPatch,
  bulk,
  setBulk,
  attempt,
  status,
}: Props) {
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <ControlInput
          aria-label={text('Search Fibonacci levels')}
          placeholder={text('Find a ratio or label…')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={cn(inputClass, 'min-w-32 flex-1')}
        />
        <ControlButton
          type="button"
          className={CHART_CONTROL}
          onClick={() =>
            config({
              levels: settings.levels.map((l) => ({
                ...l,
                enabled: true,
              })),
            })
          }
        >
          {text('Show all')}
        </ControlButton>
        <ControlButton
          type="button"
          className={CHART_CONTROL}
          onClick={() =>
            config({
              levels: settings.levels.map((l) => ({
                ...l,
                enabled: false,
              })),
            })
          }
        >
          {text('Hide all')}
        </ControlButton>
        <ControlButton
          type="button"
          className={CHART_CONTROL}
          onClick={() =>
            config({
              levels: [...settings.levels].sort((a, b) => a.value - b.value),
            })
          }
        >
          {text('Sort ratios')}
        </ControlButton>
        <ControlButton
          type="button"
          disabled={settings.levels.length >= MAX_FIB_LEVELS}
          className={cn(CHART_CONTROL, 'bg-primary/10 text-primary disabled:opacity-40')}
          onClick={add}
        >
          <Plus className="h-3.5 w-3.5" />
          {text('Add level')}
        </ControlButton>
      </div>
      <div className="overflow-x-auto rounded border border-border">
        <table className="w-full min-w-[660px] text-left text-[11px]">
          <thead className="bg-secondary/40 text-[10px] text-muted-foreground">
            <tr>
              <th>{text('On')}</th>
              <th>{text('Ratio')}</th>
              <th>{text('Custom label')}</th>
              <th>{text('Color')}</th>
              <th>{text('Width')}</th>
              <th>{text('Line style')}</th>
              <th>{text('Price')}</th>
              <th>
                <span className="sr-only">{text('Actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {settings.levels.map((level, index) => {
              if (
                search &&
                !`${level.value} ${level.text ?? ''}`
                  .toLowerCase()
                  .includes(search.toLowerCase())
              ) {
                return null;
              }
              const label = `Level ${index + 1}`;
              const calculated = fibDrawingPrice(drawing, level.value, settings);

              return (
                <LevelRows
                  key={level.id}
                  level={level}
                  label={label}
                  drawing={drawing}
                  settings={settings}
                  calculated={calculated === null ? '—' : price(calculated)}
                  expanded={expanded === level.id}
                  onExpand={() => setExpanded(expanded === level.id ? null : level.id)}
                  patch={(p) => levelPatch(level.id, p)}
                  remove={() =>
                    config({
                      levels: settings.levels.filter((l) => l.id !== level.id),
                    })
                  }
                  duplicate={() => {
                    if (settings.levels.length < MAX_FIB_LEVELS) {
                      config({
                        levels: [
                          ...settings.levels.slice(0, index + 1),
                          { ...level, id: createUuid() },
                          ...settings.levels.slice(index + 1),
                        ],
                      });
                    }
                  }}
                />
              );
            })}
          </tbody>
        </table>
      </div>
      {!settings.levels.length && (
        <p className="py-6 text-center text-[11px] text-muted-foreground">
          {text('No levels. Add a level or choose a preset.')}
        </p>
      )}
      <p className="mt-2 text-[11px] text-muted-foreground">
        {text(
          'Ratios may be negative or above 1. Each level can override the master style. Open its settings for labels and the band to the next enabled ratio.',
        )}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <ControlInput
          aria-label={text('Bulk Fibonacci ratios')}
          value={bulk}
          onChange={(e) => setBulk(e.target.value)}
          placeholder={text('0, 23.6%, 0.382, 0.5, 0.618, 1…')}
          className={cn(inputClass, 'min-w-40 flex-1')}
        />
        <ControlButton
          type="button"
          className={CHART_CONTROL}
          onClick={() =>
            attempt(() => {
              const values = parseFibRatios(bulk);
              config({ levels: makeFibLevels(values) });
              setExpanded(null);
              status(`Replaced with ${values.length} levels.`);
            })
          }
        >
          {text('Replace ratios')}
        </ControlButton>
      </div>
    </>
  );
}
