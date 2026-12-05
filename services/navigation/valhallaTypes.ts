// ─── Raw Valhalla /route response types ───────────────────────────────────────
// Wire format only — never used past valhallaMapper.ts. Lengths are in the
// requested units (kilometres), times in seconds, shapes are polyline6.

export interface ValhallaManeuver {
  type:                    number;
  instruction?:            string;
  verbal_pre_transition_instruction?: string;
  street_names?:           string[];
  begin_street_names?:     string[];
  time:                    number;
  length:                  number;
  begin_shape_index:       number;
  end_shape_index?:        number;
  roundabout_exit_count?:  number;
  travel_mode?:            string;
}

export interface ValhallaLeg {
  shape:     string;
  maneuvers: ValhallaManeuver[];
  summary?:  { time?: number; length?: number };
}

export interface ValhallaTrip {
  status:          number;
  status_message?: string;
  units?:          string;
  legs:            ValhallaLeg[];
  summary:         { time: number; length: number; has_ferry?: boolean };
}

export interface ValhallaRouteResponse {
  trip?:        ValhallaTrip;
  // Error responses
  error_code?:  number;
  error?:       string;
  status_code?: number;
}

export interface ValhallaLocation {
  lat:  number;
  lon:  number;
  type: 'break' | 'through' | 'via' | 'break_through';
  /** Preferred direction of travel at this location (degrees, 0 = north). */
  heading?:           number;
  /** How far (degrees) a street may deviate from `heading` and still match. */
  heading_tolerance?: number;
}
