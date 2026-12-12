import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import GameMap from './GameMap.tsx';
import FreeDrivePads from './FreeDrivePads.tsx';
import RadioPanel from './RadioPanel.tsx';
import NavigationContext from './NavigationContext.tsx';
import { useLanguage } from '../i18n/LanguageContext.tsx';
import { advanceFreeDrive, buildRoadNetwork, createFreeDrive, nearestRoadPoint, type FreeDriveInput, type RoadNetwork, type RoadWay } from '../game/freeDrive.ts';
import { combineDriveInputs, gamepadDriveInput, keyboardDriveInput } from '../game/freeDriveInput.ts';
import { startGameLoop } from '../game/gameLoop.ts';
import { getEnvironmentState } from '../game/environment.ts';
import { getNavigationContext } from '../game/navigationContext.ts';
import { formatDistance, formatManeuverInstruction, maneuverIcon } from '../game/navigationInstructions.ts';
import { requestNearbyRoads } from '../services/roadsService.ts';
import { fetchRadioStations, RADIO_REFRESH_DISTANCE_METERS } from '../services/radioService.ts';
import { fetchWeather, WEATHER_REFRESH_DISTANCE_METERS, WEATHER_REFRESH_INTERVAL_MS } from '../services/weatherService.ts';
import { fetchElevationsAt } from '../services/elevationService.ts';
import { enrichRouteLocations, reverseGeocode, searchLocations } from '../services/routingService.ts';
import { distanceBetweenCoordinates } from '../utils/geo.ts';
import { buildJourneyPath, locateOnJourney } from '../game/freeDriveJourney.ts';
import { requestRoute, RouteRequestError } from '../services/routingService.ts';
import { COLLISION_INTENSITY_STORAGE_KEY, STEERING_SENSITIVITY_STORAGE_KEY } from '../services/mapConfig.ts';
import { VEHICLES, getVehicle } from '../types/vehicle.ts';
import type { AdministrativeLocation, Coordinate, GeocodingResult, Route } from '../types/route.ts';
import type { RadioStation } from '../types/radio.ts';
import type { LiveWeather } from '../types/weather.ts';

type FreePanel = 'place' | 'trip' | 'drive' | 'map' | 'status';
const DEFAULT_CENTER: Coordinate = { latitude: -19.9191, longitude: -43.9386 };
const emptyInput = (): FreeDriveInput => ({ steering: 0, throttle: 0, brake: 0 });
const EARTH_RADIUS_METERS = 6_371_000;
function coordinateAlongBearing(point: Coordinate, bearing: number, distanceMeters: number): Coordinate {
  const angle = bearing * Math.PI / 180, latitude = point.latitude * Math.PI / 180;
  return {
    latitude: point.latitude + Math.cos(angle) * distanceMeters / EARTH_RADIUS_METERS * 180 / Math.PI,
    longitude: point.longitude + Math.sin(angle) * distanceMeters / (EARTH_RADIUS_METERS * Math.max(0.01, Math.cos(latitude))) * 180 / Math.PI,
  };
}
const bearingDifference = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
const storedNumber = (key: string, fallback: number, min: number, max: number) => {
  const saved = localStorage.getItem(key);
  if (saved === null) return fallback;
  const value = Number(saved);
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
};

export default function FreeDriveGame({ onBack }: { onBack: () => void }) {
  const { t, language } = useLanguage();
  const [drive, setDrive] = useState(() => createFreeDrive(DEFAULT_CENTER));
  const [roads, setRoads] = useState<RoadWay[]>([]);
  const [vehicleId, setVehicleId] = useState('car-2');
  const [cameraMode, setCameraMode] = useState<'chase' | 'orbit'>('chase');
  const [activePanel, setActivePanel] = useState<FreePanel | null>('place');
  const [selectingStart, setSelectingStart] = useState(false);
  const [selectingDestination, setSelectingDestination] = useState(false);
  const [steeringSensitivity, setSteeringSensitivity] = useState(() => storedNumber(STEERING_SENSITIVITY_STORAGE_KEY, 1.5, 0.8, 2.5));
  const [collisionIntensity, setCollisionIntensity] = useState(() => storedNumber(COLLISION_INTENSITY_STORAGE_KEY, 1, 0, 1));
  const [destination, setDestination] = useState<Coordinate | null>(null);
  const [destinationName, setDestinationName] = useState('');
  const [journeyRoute, setJourneyRoute] = useState<Route | null>(null);
  const [routing, setRouting] = useState(false), [routeError, setRouteError] = useState<string | null>(null);
  const [destinationSearch, setDestinationSearch] = useState(''), [destinationSearching, setDestinationSearching] = useState(false), [destinationResults, setDestinationResults] = useState<GeocodingResult[]>([]);
  const [ready, setReady] = useState(false), [loading, setLoading] = useState(false), [error, setError] = useState<'freeRoadsError' | 'freeNoRoad' | null>(null);
  const [recenterToken, setRecenterToken] = useState(0);
  const [search, setSearch] = useState(''), [searching, setSearching] = useState(false), [results, setResults] = useState<GeocodingResult[]>([]);
  const [gamepadName, setGamepadName] = useState('');
  const [radioStations, setRadioStations] = useState<RadioStation[]>([]);
  const [radioLocation, setRadioLocation] = useState<{ city?: string; region?: string; country?: string } | null>(null);
  const [radioLoading, setRadioLoading] = useState(false), [radioError, setRadioError] = useState<string | null>(null), [radioStale, setRadioStale] = useState(false);
  const [weather, setWeather] = useState<LiveWeather | null>(null), [weatherError, setWeatherError] = useState<string | null>(null), [weatherStale, setWeatherStale] = useState(false);
  const [weatherPollTick, setWeatherPollTick] = useState(0);
  const [liveLocation, setLiveLocation] = useState<AdministrativeLocation | null>(null);
  const [navigationEvent, setNavigationEvent] = useState<{ label: string; detail: string } | null>(null);
  const roadsRef = useRef<RoadWay[]>([]), networkRef = useRef<RoadNetwork | null>(null);
  const keys = useRef(new Set<string>()), touchInput = useRef<FreeDriveInput>(emptyInput());
  const requestRef = useRef<AbortController | null>(null), loadedCenter = useRef<Coordinate | null>(null), requestedPoint = useRef(DEFAULT_CENTER), lastAttempt = useRef(0);
  const routeRequestRef = useRef<AbortController | null>(null);
  const enrichmentRequestRef = useRef<AbortController | null>(null), locationRequestRef = useRef<AbortController | null>(null);
  const locationAnchor = useRef<Coordinate | null>(null), previousLocation = useRef<AdministrativeLocation | null>(null);
  const weatherRequestRef = useRef<AbortController | null>(null), weatherAnchor = useRef<Coordinate | null>(null), weatherFetchedAt = useRef(0);
  const elevationRequestRef = useRef<AbortController | null>(null), elevationAnchor = useRef<{ position: Coordinate; bearing: number } | null>(null);
  const radioAnchor = useRef<Coordinate | null>(null), radioRequestRef = useRef<AbortController | null>(null);
  const vehicle = getVehicle(vehicleId);
  const hasJourney = Boolean(journeyRoute);
  const journeyPath = useMemo(() => journeyRoute ? buildJourneyPath(journeyRoute) : null, [journeyRoute]);
  const journeyPosition = journeyPath ? locateOnJourney(journeyPath, drive.position) : null;
  const arrived = Boolean(destination && distanceBetweenCoordinates(drive.position, destination) < 25);
  const offRoute = Boolean(journeyPosition && journeyPosition.distanceMeters > 25);
  const navigation = journeyRoute && journeyPosition && !offRoute ? getNavigationContext(journeyRoute, journeyPosition.traveledMeters, 'unknown') : null;
  const currentLocation = liveLocation ? {
    city: liveLocation.city ?? navigation?.currentLocation?.city,
    region: liveLocation.region ?? navigation?.currentLocation?.region,
    country: liveLocation.country ?? navigation?.currentLocation?.country,
  } : navigation?.currentLocation;
  const navigationWithLocation = navigation ? { ...navigation, currentLocation } : null;
  useEffect(() => { localStorage.setItem(STEERING_SENSITIVITY_STORAGE_KEY, String(steeringSensitivity)); }, [steeringSensitivity]);
  useEffect(() => { localStorage.setItem(COLLISION_INTENSITY_STORAGE_KEY, String(collisionIntensity)); }, [collisionIntensity]);

  const loadRoads = useCallback(async (point: Coordinate, placeCar: boolean) => {
    if (requestRef.current) {
      if (!placeCar) return;
      requestRef.current.abort();
    }
    const controller = new AbortController();
    requestRef.current = controller;
    requestedPoint.current = point;
    loadedCenter.current = point;
    lastAttempt.current = Date.now();
    setLoading(true); setError(null);
    if (placeCar) setDrive(state => ({ ...state, running: false }));
    try {
      const fetched = await requestNearbyRoads(point, controller.signal);
      if (controller.signal.aborted) return;
      const retained = placeCar ? [] : roadsRef.current.filter(road => road.coordinates.some(([lon, lat]) =>
        distanceBetweenCoordinates({ latitude: lat, longitude: lon }, point) < 2400));
      const merged = [...new Map([...retained, ...fetched].map(road => [road.id, road])).values()];
      const network = buildRoadNetwork(merged, point);
      if (!network.segments.length) { setError('freeNoRoad'); if (placeCar) setReady(false); return; }
      roadsRef.current = merged; networkRef.current = network; setRoads(merged);
      if (placeCar) {
        const snap = nearestRoadPoint(network, point);
        if (!snap || snap.distanceMeters > 100) { setError('freeNoRoad'); setReady(false); return; }
        setDrive(createFreeDrive(snap.position, snap.bearing));
        setReady(true); setRecenterToken(value => value + 1); setActivePanel(null);
      }
    } catch {
      if (!controller.signal.aborted) setError('freeRoadsError');
    } finally {
      if (requestRef.current === controller) { requestRef.current = null; setLoading(false); }
    }
  }, []);

  useEffect(() => { void loadRoads(DEFAULT_CENTER, true); return () => { requestRef.current?.abort(); routeRequestRef.current?.abort(); enrichmentRequestRef.current?.abort(); locationRequestRef.current?.abort(); weatherRequestRef.current?.abort(); radioRequestRef.current?.abort(); elevationRequestRef.current?.abort(); }; }, [loadRoads]);
  const radioEnabled = activePanel === 'trip' || hasJourney || radioStations.length > 0;
  useEffect(() => {
    if (!hasJourney) return;
    const timer = window.setInterval(() => setWeatherPollTick(value => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, [hasJourney]);
  useEffect(() => {
    if (!ready || !radioEnabled || radioRequestRef.current || radioAnchor.current && distanceBetweenCoordinates(radioAnchor.current, drive.position) < RADIO_REFRESH_DISTANCE_METERS) return;
    const controller = new AbortController();
    radioRequestRef.current = controller;
    radioAnchor.current = drive.position;
    setRadioLoading(true); setRadioStale(radioStations.length > 0);
    void fetchRadioStations(drive.position, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setRadioStations(value.stations); setRadioLocation(value.location); setRadioError(null); setRadioStale(false);
    }).catch(reason => {
      if (!controller.signal.aborted) setRadioError(reason instanceof Error ? reason.message : t('unavailable'));
    }).finally(() => {
      if (radioRequestRef.current === controller) radioRequestRef.current = null;
      if (!controller.signal.aborted) setRadioLoading(false);
    });
  }, [ready, radioEnabled, radioStations.length, drive.position, t]);
  useEffect(() => {
    if (!journeyRoute || !ready || locationRequestRef.current || locationAnchor.current && distanceBetweenCoordinates(locationAnchor.current, drive.position) < 1000) return;
    const controller = new AbortController();
    locationRequestRef.current = controller;
    locationAnchor.current = drive.position;
    void reverseGeocode(drive.position, controller.signal).then(value => {
      if (!controller.signal.aborted && value) setLiveLocation(value);
    }).catch(() => undefined).finally(() => {
      if (locationRequestRef.current === controller) locationRequestRef.current = null;
    });
  }, [journeyRoute, ready, drive.position]);
  useEffect(() => {
    if (!journeyRoute || weatherRequestRef.current) return;
    const moved = !weatherAnchor.current || distanceBetweenCoordinates(weatherAnchor.current, drive.position) >= WEATHER_REFRESH_DISTANCE_METERS;
    const expired = Date.now() - weatherFetchedAt.current >= WEATHER_REFRESH_INTERVAL_MS;
    if (!moved && !expired) return;
    const controller = new AbortController();
    weatherRequestRef.current = controller;
    weatherAnchor.current = drive.position;
    setWeatherStale(Boolean(weather));
    void fetchWeather(drive.position, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setWeather(value); setWeatherError(null); setWeatherStale(false); weatherFetchedAt.current = Date.now();
    }).catch(reason => {
      if (!controller.signal.aborted) setWeatherError(reason instanceof Error ? reason.message : t('weatherUnavailable'));
    }).finally(() => {
      if (weatherRequestRef.current === controller) weatherRequestRef.current = null;
    });
  }, [journeyRoute, drive.position, weather, weatherPollTick, t]);
  useEffect(() => {
    if (!ready || elevationRequestRef.current) return;
    const anchor = elevationAnchor.current;
    if (anchor && distanceBetweenCoordinates(anchor.position, drive.position) < 450 && bearingDifference(anchor.bearing, drive.bearing) < 60) return;
    const sampleAnchor = { position: drive.position, bearing: drive.bearing };
    const behind = coordinateAlongBearing(sampleAnchor.position, sampleAnchor.bearing + 180, 100);
    const ahead = coordinateAlongBearing(sampleAnchor.position, sampleAnchor.bearing, 100);
    const controller = new AbortController();
    elevationRequestRef.current = controller;
    elevationAnchor.current = sampleAnchor;
    void fetchElevationsAt([behind, ahead], controller.signal).then(values => {
      if (controller.signal.aborted || values.length !== 2 || values[0] === null || values[1] === null) return;
      const grade = Math.max(-18, Math.min(18, (values[1]! - values[0]!) / 2));
      setDrive(state => ({ ...state, terrainGradePercent: grade }));
    }).catch(() => undefined).finally(() => {
      if (elevationRequestRef.current === controller) elevationRequestRef.current = null;
    });
  }, [ready, drive.position, drive.bearing]);
  useEffect(() => {
    if (!journeyRoute || !currentLocation) { previousLocation.current = null; return; }
    const previous = previousLocation.current;
    previousLocation.current = currentLocation;
    const city = currentLocation.city, region = currentLocation.region, country = currentLocation.country;
    const detail = city && previous && city !== previous.city ? city
      : region && previous && region !== previous.region ? region
      : country && previous && country !== previous.country ? country : null;
    if (!detail) return;
    setNavigationEvent({ label: t('entering'), detail });
  }, [journeyRoute, currentLocation?.city, currentLocation?.region, currentLocation?.country, t]);
  useEffect(() => {
    if (!navigationEvent) return;
    const timer = window.setTimeout(() => setNavigationEvent(null), 4500);
    return () => window.clearTimeout(timer);
  }, [navigationEvent]);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      const element = event.target as HTMLElement | null;
      if (element?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(event.code)) event.preventDefault();
      keys.current.add(event.code);
    };
    const up = (event: KeyboardEvent) => keys.current.delete(event.code);
    const clear = () => { keys.current.clear(); touchInput.current = emptyInput(); };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up); window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clear);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', clear); document.removeEventListener('visibilitychange', clear); };
  }, []);
  useEffect(() => startGameLoop(delta => {
    const gamepad = navigator.getGamepads?.().find(pad => pad?.connected) ?? null;
    setGamepadName(current => current === (gamepad?.id ?? '') ? current : gamepad?.id ?? '');
    const network = networkRef.current;
    if (!network || delta <= 0) return;
    const input = combineDriveInputs(keyboardDriveInput(keys.current), gamepadDriveInput(gamepad), touchInput.current);
    setDrive(state => advanceFreeDrive(state, delta, input, network, vehicle, steeringSensitivity));
  }), [vehicle, steeringSensitivity]);
  useEffect(() => {
    if (!ready || !loadedCenter.current || requestRef.current || Date.now() - lastAttempt.current < 1000) return;
    if (distanceBetweenCoordinates(loadedCenter.current, drive.position) > 450) void loadRoads(drive.position, false);
  }, [drive.position, ready, loadRoads]);

  const searchPlace = async () => {
    if (!search.trim()) return;
    setSearching(true); setResults([]);
    try { setResults(await searchLocations(search)); } catch { setError('freeRoadsError'); }
    finally { setSearching(false); }
  };
  const choosePlace = (point: Coordinate) => { routeRequestRef.current?.abort(); enrichmentRequestRef.current?.abort(); locationRequestRef.current?.abort(); weatherRequestRef.current?.abort(); elevationRequestRef.current?.abort(); elevationRequestRef.current = null; elevationAnchor.current = null; locationRequestRef.current = null; weatherRequestRef.current = null; setJourneyRoute(null); setDestination(null); setDestinationName(''); setSelectingStart(false); setResults([]); setLiveLocation(null); setWeather(null); setNavigationEvent(null); void loadRoads(point, true); };
  const chooseDestination = async (point: Coordinate, name = '') => {
    routeRequestRef.current?.abort(); enrichmentRequestRef.current?.abort();
    const controller = new AbortController(); routeRequestRef.current = controller;
    setSelectingDestination(false); setDestinationResults([]); setRouting(true); setRouteError(null);
    try {
      const route = await requestRoute(drive.position, point, controller.signal, drive.bearing);
      if (controller.signal.aborted) return;
      setDestination(route.coordinates[route.coordinates.length - 1]); setDestinationName(name || `${point.latitude.toFixed(4)}, ${point.longitude.toFixed(4)}`);
      locationRequestRef.current?.abort(); weatherRequestRef.current?.abort();
      locationRequestRef.current = null; weatherRequestRef.current = null;
      locationAnchor.current = null; weatherAnchor.current = null; weatherFetchedAt.current = 0; previousLocation.current = null;
      setLiveLocation(null); setWeather(null); setWeatherError(null); setNavigationEvent(null);
      setJourneyRoute(route);
      setActivePanel(null);
      const enrichmentController = new AbortController();
      enrichmentRequestRef.current = enrichmentController;
      void enrichRouteLocations(route, enrichmentController.signal).then(enriched => {
        if (!enrichmentController.signal.aborted) setJourneyRoute(enriched);
      }).catch(() => undefined).finally(() => {
        if (enrichmentRequestRef.current === enrichmentController) enrichmentRequestRef.current = null;
      });
    } catch (reason) {
      if (!controller.signal.aborted) setRouteError(reason instanceof RouteRequestError && reason.code === 'NO_ROUTE' ? t('noRoute') : t('routeServiceError'));
    } finally { if (routeRequestRef.current === controller) { routeRequestRef.current = null; setRouting(false); } }
  };
  const endJourney = () => {
    routeRequestRef.current?.abort(); enrichmentRequestRef.current?.abort(); locationRequestRef.current?.abort(); weatherRequestRef.current?.abort();
    locationRequestRef.current = null; weatherRequestRef.current = null;
    setRouting(false); setJourneyRoute(null); setDestination(null); setDestinationName('');
    setLiveLocation(null); setWeather(null); setNavigationEvent(null);
  };
  const searchDestination = async () => {
    if (!destinationSearch.trim()) return;
    setDestinationSearching(true); setDestinationResults([]); setRouteError(null);
    try { const items = await searchLocations(destinationSearch); setDestinationResults(items); if (!items.length) setRouteError(t('noLocations')); }
    catch { setRouteError(t('searchFailed')); }
    finally { setDestinationSearching(false); }
  };
  const environment = useMemo(() => getEnvironmentState(Date.now() - drive.elapsedSeconds * 1000, drive.elapsedSeconds), [drive.elapsedSeconds]);
  const weatherDescription = weather ? t(weather.rainLevel === 'heavy' ? 'weatherHeavyRain' : weather.rainLevel === 'rain' ? 'weatherRainy' : weather.rainLevel === 'snow' ? 'weatherSnowy' : 'weatherDry') : '';
  const weatherSource = weather?.source === 'windy' ? 'Windy/GFS' : 'Open-Meteo';
  const weatherTime = weather ? `${new Date(/(?:Z|[+-]\d{2}:\d{2})$/.test(weather.observedAt) ? weather.observedAt : `${weather.observedAt}Z`).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC` : '';
  const panelHeading = (title: string) => <div className="workspace-panel-heading"><div><small>MANN · {t('freeMode')}</small><h2>{title}</h2></div><button type="button" onClick={() => setActivePanel(null)} aria-label={t('closePanel')}>×</button></div>;
  const panels: Array<{ id: FreePanel; label: string; icon: string }> = [
    { id: 'place', label: t('freePlace'), icon: '⌖' }, { id: 'trip', label: t('travelMode'), icon: '↗' }, { id: 'drive', label: t('drivingSettings'), icon: '◉' },
    { id: 'map', label: t('mapView'), icon: '▦' }, { id: 'status', label: t('statusPanel'), icon: '▤' },
  ];

  return <main className="app-shell free-drive-shell">
    <GameMap position={drive.position} bearing={drive.bearing} route={journeyRoute} freeRoads={roads} guidePath={null} collisionIntensity={collisionIntensity} traveledDistance={offRoute ? 0 : journeyPosition?.traveledMeters ?? 0} running={drive.running} restartToken={0} origin={null} destination={destination}
      selectMode={selectingStart ? 'free-start' : selectingDestination ? 'free-destination' : null} onMapPick={point => { if (selectingStart) choosePlace(point); else if (selectingDestination) void chooseDestination(point); }} cameraMode={cameraMode} timeMultiplier={1} recenterToken={recenterToken}
      environment={environment} mapPanelOpen={activePanel === 'map'} onCloseMapPanel={() => setActivePanel(null)} mapPanelTitle={t('mapLayers')} closeLabel={t('closePanel')} />
    <header className="drive-bar">
      <div className="drive-brand"><strong>MANN</strong><small>{t('freeMode').toUpperCase()}</small></div>
      <div className="drive-speed" aria-label={t('currentSpeed')}><strong>{Math.round(Math.abs(drive.speedKmh))}</strong><span>{t('speedUnit')}</span>{drive.speedKmh < -0.5 && <em className="playback-rate">R</em>}</div>
      <div className="drive-bar-actions"><button type="button" className="drive-primary" disabled={!ready || loading} onClick={() => setDrive(state => ({ ...state, running: !state.running }))}>{drive.running ? t('pause') : t('startDriving')}</button>
        <button type="button" className="drive-icon-button" onClick={() => setRecenterToken(value => value + 1)} aria-label={t('recenter')} title={t('recenter')}>⌖</button></div>
    </header>
    {journeyPath && destination && <button type="button" className="journey-guidance" onClick={() => setActivePanel('trip')}><small>{t('travelMode')} · {destinationName}</small><strong>{arrived ? t('destinationReached') : `${t('remaining')} ${Math.max(0, (journeyPath.totalMeters - (journeyPosition?.traveledMeters ?? 0)) / 1000).toFixed(2)} km`}</strong>{offRoute && !arrived && <span>{t('travelOffRoute')}</span>}{navigation?.nextManeuver && !arrived && <span className="journey-turn">{maneuverIcon(navigation.nextManeuver)} {t('in')} {formatDistance(navigation.distanceToManeuverMeters ?? 0)} · {formatManeuverInstruction(navigation.nextManeuver, language)}</span>}{weather && <span className="journey-weather">{Math.round(weather.temperatureC)} °C · {weatherDescription} · {weatherSource}{weather.dataKind === 'forecast' ? ` · ${t('weatherForecast')}` : ''}{weatherStale ? ` · ${t('stale')}` : ''}</span>}</button>}
    {navigationEvent && <aside className="navigation-event free-city-event" aria-live="polite"><small>{navigationEvent.label}</small><strong>{navigationEvent.detail}</strong></aside>}
    {(loading || error) && <div className="free-road-message" role="status">{loading ? t('freeLoadingRoads') : t(error!)}{error && <button type="button" onClick={() => void loadRoads(requestedPoint.current, !ready)}>{t('retry')}</button>}</div>}
    {(selectingStart || selectingDestination) && <div className="map-pick-prompt" role="status"><span>{selectingStart ? t('freePickRoad') : t('travelPickDestination')}</span><button type="button" onClick={() => { setSelectingStart(false); setSelectingDestination(false); }}>{t('cancelSelection')}</button></div>}
    <nav className="workspace-menu" aria-label={t('sections')}>
      {panels.map(item => <button key={item.id} type="button" className={activePanel === item.id ? 'is-active' : ''} aria-expanded={activePanel === item.id} aria-controls={'panel-' + item.id} title={item.label} onClick={() => setActivePanel(current => current === item.id ? null : item.id)}><span className="menu-icon">{item.icon}</span><span className="menu-label">{item.label}</span></button>)}
      <button type="button" className="free-back" onClick={onBack} title={t('backToMenu')}><span className="menu-icon">↩</span><span className="menu-label">{t('menu')}</span></button>
    </nav>
    <section id="panel-place" className="workspace-panel" hidden={activePanel !== 'place'}>
      {panelHeading(t('freePlace'))}<div className="free-panel-content"><p>{t('freePlaceHint')}</p>
        <button type="button" onClick={() => { setSelectingStart(true); setActivePanel(null); }}>{t('freePickRoad')}</button>
        <label>{t('search')}<div className="free-search"><input value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void searchPlace(); }} placeholder={t('originSearch')} /><button type="button" disabled={searching} onClick={() => void searchPlace()}>{searching ? '…' : t('search')}</button></div></label>
        <div className="free-search-results">{results.map(result => <button type="button" key={result.id} onClick={() => choosePlace({ latitude: result.lat, longitude: result.lon })}>{result.displayName}</button>)}</div>
        <small>{t('freeRoadHint')}</small></div>
    </section>
    <section id="panel-trip" className="workspace-panel" hidden={activePanel !== 'trip'}>
      {panelHeading(t('travelMode'))}<div className="free-panel-content">
        <p>{t('travelHint')}</p>
        {navigationWithLocation && <NavigationContext context={navigationWithLocation} completed={arrived} />}
        {weather && <div className="free-trip-weather"><strong>{Math.round(weather.temperatureC)} °C · {weatherDescription}</strong><small>{weatherSource} · {weather.dataKind === 'forecast' ? t('weatherForecast') : t('weatherCurrent')}{weatherTime ? ` ${weatherTime}` : ''}{weatherStale ? ` · ${t('stale')}` : ''}</small></div>}
        {!weather && weatherError && <small className="free-collision">{t('weatherUnavailable')}</small>}
        <button type="button" disabled={!ready || routing} onClick={() => { setSelectingDestination(true); setActivePanel(null); }}>{t('travelPickDestination')}</button>
        <label>{t('destinationSearch')}<div className="free-search"><input value={destinationSearch} onChange={event => setDestinationSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void searchDestination(); }} placeholder={t('destinationSearch')} /><button type="button" disabled={destinationSearching || routing} onClick={() => void searchDestination()}>{destinationSearching ? '…' : t('search')}</button></div></label>
        <div className="free-search-results">{destinationResults.map(result => <button type="button" key={result.id} disabled={!ready || routing} onClick={() => void chooseDestination({ latitude: result.lat, longitude: result.lon }, result.displayName)}>{result.displayName}</button>)}</div>
        {routing && <span role="status">{t('loadingRoute')}</span>}
        {routeError && <span className="free-collision" role="alert">{routeError}</span>}
        {journeyPath && destination && <div className="journey-summary"><strong>{destinationName}</strong><span>{arrived ? t('destinationReached') : `${t('remaining')} ${Math.max(0, (journeyPath.totalMeters - (journeyPosition?.traveledMeters ?? 0)) / 1000).toFixed(2)} km`}</span>{journeyPosition && journeyPosition.distanceMeters > 25 && !arrived && <span className="free-collision">{t('travelOffRoute')}</span>}<button type="button" disabled={routing} onClick={() => void chooseDestination(destination, destinationName)}>{t('travelRecalculate')}</button><button type="button" onClick={endJourney}>{t('travelEnd')}</button></div>}
        <div className="free-trip-radio"><h3>{t('radio')}</h3><RadioPanel stations={radioStations} location={radioLocation} loading={radioLoading} error={radioError} stale={radioStale} expanded={activePanel === 'trip'} onToggle={() => setActivePanel(null)} emptyMessage={t('noStations')} /></div>
      </div>
    </section>
    <section id="panel-drive" className="workspace-panel" hidden={activePanel !== 'drive'}>
      {panelHeading(t('drivingSettings'))}<div className="free-panel-content">
        <label>{t('vehicle')}<select value={vehicleId} onChange={event => setVehicleId(event.target.value)}>{VEHICLES.map(item => <option value={item.id} key={item.id}>{item.name} · {item.maxSpeedKmh} km/h</option>)}</select></label>
        <label>{t('camera')}<select value={cameraMode} onChange={event => setCameraMode(event.target.value as 'chase' | 'orbit')}><option value="chase">{t('chase')}</option><option value="orbit">{t('orbit')}</option></select></label>
        <label>{t('steeringSensitivity')} · {Math.round(steeringSensitivity * 100)}%<input type="range" min="0.8" max="2.5" step="0.1" value={steeringSensitivity} onChange={event => setSteeringSensitivity(Number(event.target.value))} /></label>
        <label>{t('collisionIntensity')} · {Math.round(collisionIntensity * 100)}%<input type="range" min="0" max="1" step="0.05" value={collisionIntensity} onChange={event => setCollisionIntensity(Number(event.target.value))} /></label>
        <p>{t('freeKeyboardHint')}</p><p>{t('freeGamepadHint')}</p><small>{gamepadName ? `${t('freeGamepadConnected')}: ${gamepadName}` : t('freeGamepadWaiting')}</small>
      </div>
    </section>
    <section id="panel-status" className="workspace-panel" hidden={activePanel !== 'status'}>
      {panelHeading(t('statusPanel'))}<div className="free-panel-content free-stats"><strong>{Math.round(Math.abs(drive.speedKmh))} km/h</strong><span>{t('traveled')} {(drive.distanceMeters / 1000).toFixed(2)} km</span><span>{t('freeRoadsLoaded')}: {roads.length}</span>{drive.terrainGradePercent !== null && <span>{t('terrainGrade')} {drive.terrainGradePercent >= 0 ? '+' : ''}{drive.terrainGradePercent.toFixed(1)}%</span>}<span>{gamepadName ? t('freeGamepadConnected') : t('freeGamepadWaiting')}</span>{journeyPath && <span>{t('travelMode')}: {arrived ? t('destinationReached') : `${Math.max(0, (journeyPath.totalMeters - (journeyPosition?.traveledMeters ?? 0)) / 1000).toFixed(2)} km`}</span>}{drive.colliding && <span className="free-collision">{t('freeRoadEdge')}</span>}</div>
    </section>
    <FreeDrivePads input={touchInput} enabled={drive.running && ready} />
  </main>;
}
