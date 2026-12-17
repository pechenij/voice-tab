// Общие типы для всех модулей распознавания.

/** Запись: моно-сигнал с частотой дискретизации. */
export interface Recording {
  samples: Float32Array;
  sampleRate: number;
}

/** Кривая высоты тона: по одному значению на кадр. */
export interface PitchTrack {
  hopSec: number;          // шаг между кадрами, секунды
  times: Float32Array;     // время центра кадра, секунды
  hz: Float32Array;        // частота, Гц (0 — нет тона)
  conf: Float32Array;      // уверенность 0..1
  rmsDb: Float32Array;     // громкость кадра, дБ
}

/** Одна нота мелодии. midi — номер ноты (60 = C4). */
export interface Note {
  start: number;   // секунды
  end: number;     // секунды
  midi: number;    // целый номер ноты
  cents?: number;  // насколько спето выше/ниже, центы
  conf?: number;   // средняя уверенность
  /** Нота началась без паузы и без нового слога — голос «перетёк» из предыдущей. */
  legato?: boolean;
  /** Номер ноты до притяжки к гамме (если её поправили). */
  sungMidi?: number;
}

export interface TranscribeResult {
  notes: Note[];
  track?: PitchTrack;
  tuningCents?: number;  // общий сдвиг строя голоса, центы
  ms: number;            // сколько заняло распознавание
  backend?: string;      // на чём считалось (для basic-pitch: webgl или cpu)
}

export type ModuleId = 'swiftf0' | 'basicpitch' | 'pitchy';

/** Общий интерфейс сменного модуля распознавания. */
export interface Transcriber {
  id: ModuleId;
  name: string;
  /** Подготовка (загрузка модели). Можно вызывать повторно. */
  load(onStatus?: (s: string) => void): Promise<void>;
  transcribe(rec: Recording, onStatus?: (s: string) => void): Promise<TranscribeResult>;
}
