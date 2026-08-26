import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import pLimit from 'p-limit';
import delay from 'delay.js';
import { orderBy, random, shuffle } from 'lodash';

import usePopup from '#store/usePopup';
import useFastDraw from '#store/useFastDraw';
import useXRay from '#store/useXRay';
import type Tournament from '#model/Tournament';
import type Team from '#model/team/GsTeam';
import generatePairings from '#engine/dfs/ls/generatePairings/index';
import generateSchedule from '#engine/dfs/ls/generateSchedule/index';
import usePageVisible from '#utils/hooks/usePageVisible';
import formatDuration from '#utils/formatDuration';
import useTimer from '#utils/hooks/useTimer';
import Button from '#ui/Button';
import Portal from '#ui/Portal';
import TeamBowl from '#ui/bowls/TeamBowl';
import ContentWithFlag from '#ui/table/ContentWithFlag';
import Dots from '#ui/Dots/index';

import Matrix from './Matrix';
import Schedule from './Schedule';
import ScheduleCreationDescription from './ScheduleCreationDescription';
import OpponentList from './OpponentList';
import * as styles from './styles.module.scss';

interface Props {
  tournament: Tournament;
  season: number;
  pots: readonly (readonly Team[])[];
}

function LeagueStage({ tournament, season, pots: initialPots }: Props) {
  const numMatchdays =
    tournament === 'ecl' ? initialPots.length : initialPots.length * 2;

  const numMatches = useMemo(() => {
    const numTeams = initialPots.flat().length;
    return (numTeams * numMatchdays) / 2;
  }, [initialPots, numMatchdays]);

  const [, setPopup] = usePopup();
  const [isFastDraw] = useFastDraw();
  const [isXRay] = useXRay();

  const [isMatchdayMode, setIsMatchdayMode] = useState(false);
  const [isMatrixVisible, setIsMatrixVisible] = useState(false);

  const [pairings, setPairings] = useState<(readonly [Team, Team])[]>([]);
  const [schedule, setSchedule] = useState<(readonly [Team, Team])[][][]>(
    Array.from(
      {
        length: numMatchdays,
      },
      () => [],
    ),
  );

  const limitOne = useMemo(() => pLimit(1), []);

  const animationDurationMsRef = useRef(0);
  const virtualGeneratedMatchesRef = useRef<(readonly [Team, Team])[]>([]);
  const previousPickedTeamsRef = useRef<Team[]>([]);
  const [currentPotIndex, setCurrentPotIndex] = useState(0);
  const [selectedTeam, setSelectedTeam] = useState<Team | null>(null);
  const [isGeneratingPairings, setIsGeneratingPairings] = useState(false);
  const [isFixturesDone, setIsFixturesDone] = useState(false);
  const [isScheduleGenerating, setIsScheduleGenerating] = useState(false);

  const startGeneratingSchedule = useCallback(() => {
    setIsScheduleGenerating(true);
  }, []);

  const pots = useMemo(() => [...initialPots], [initialPots]);

  const [displayedPots, setDisplayedPots] = useState(
    pots.map(pot => shuffle(pot)),
  );

  const allTeams = useMemo(() => pots.flat(), [pots]);

  const matchdaySize = allTeams.length / 2;

  const indexByTeam = useMemo(
    () => new Map(allTeams.map((t, i) => [t, i])),
    [allTeams],
  );

  useEffect(() => {
    setPopup({
      waiting: false,
    });
  }, []);

  useEffect(() => {
    setDisplayedPots(pots.map(pot => shuffle(pot)));
  }, [pots]);

  useEffect(() => {
    if (!selectedTeam) {
      return;
    }

    const abortController = new AbortController();

    const generatePairingsForSelectedTeam = async () => {
      setIsGeneratingPairings(true);

      const arePairingsAlreadyExistForSelectedTeam = pairings.some(
        m => m[0] === selectedTeam || m[1] === selectedTeam,
      );

      animationDurationMsRef.current = 1000 / (pairings.length / 100 + 1);

      const generator = generatePairings({
        season,
        tournament,
        pots,
        numMatchdays,
        pickedTeam: selectedTeam,
        previousPickedTeams: previousPickedTeamsRef.current,
        virtualGeneratedMatches: virtualGeneratedMatchesRef.current,
        signal: abortController.signal,
      });

      let hasStarted = false;
      const promises: Promise<void>[] = [];
      for await (const it of generator) {
        virtualGeneratedMatchesRef.current = it.virtualGeneratedMatches;
        const set = () => {
          setPairings(prev => [...prev, it.match]);
        };
        if (isFastDraw) {
          set();
        } else {
          const hasStartedLocal = hasStarted;
          const promise = limitOne(async () => {
            if (arePairingsAlreadyExistForSelectedTeam && !hasStartedLocal) {
              await delay(animationDurationMsRef.current);
            }
            set();
            await delay(animationDurationMsRef.current);
          });
          promises.push(promise);
        }
        hasStarted = true;
      }
      await Promise.all(promises);
      previousPickedTeamsRef.current.push(selectedTeam);
      const newCurrentPot = displayedPots[currentPotIndex].toSpliced(
        displayedPots[currentPotIndex].indexOf(selectedTeam),
        1,
      );
      const newPots = displayedPots.with(currentPotIndex, newCurrentPot);
      setDisplayedPots(newPots);
      if (newCurrentPot.length === 0) {
        if (currentPotIndex === displayedPots.length - 1) {
          setIsFixturesDone(true);
        } else {
          setCurrentPotIndex(value => value + 1);
        }
      }
      setIsGeneratingPairings(false);
    };

    generatePairingsForSelectedTeam();

    return () => {
      abortController.abort();
    };
  }, [selectedTeam]);

  const isPageActive = usePageVisible();
  const isPageActiveRef = useRef(isPageActive);
  isPageActiveRef.current = isPageActive;

  useEffect(() => {
    const abortController = new AbortController();

    if (isScheduleGenerating) {
      const formSchedule = async () => {
        const it = await generateSchedule({
          season,
          tournament,
          matchdaySize,
          allGames: pairings,
          getNumWorkers: () =>
            Math.max(
              1,
              isPageActiveRef.current
                ? navigator.hardwareConcurrency - 1
                : navigator.hardwareConcurrency >> 2,
            ),
          signal: abortController.signal,
        });
        setSchedule(it.solutionSchedule);
        setIsMatchdayMode(true);
        setIsScheduleGenerating(false);
      };

      formSchedule();
    }

    return () => {
      abortController.abort();
    };
  }, [isScheduleGenerating]);

  const isScheduleDone = useMemo(
    () => schedule.some(md => md.length > 0),
    [schedule],
  );

  const elapsedTimeMs = useTimer({
    key: isScheduleGenerating && !isScheduleDone ? true : undefined,
    intervalMs: 1000,
  });

  const elapsedTimeFormatted =
    elapsedTimeMs === undefined ? undefined : formatDuration(elapsedTimeMs);

  const handleTeamBallPick = useCallback(
    (i: number) => {
      const currentPot = displayedPots[currentPotIndex];
      const newSelectedTeam = currentPot[i];
      if (!newSelectedTeam) {
        return;
      }
      setSelectedTeam(newSelectedTeam);
    },
    [currentPotIndex, displayedPots],
  );

  useEffect(() => {
    // don't start a competing draw while one is still running: overlapping
    // draws corrupt the shared pairing state (duplicate or missing games),
    // which then makes the schedule unsolvable
    if (isFastDraw && !isGeneratingPairings) {
      const currentPot = displayedPots[currentPotIndex];
      const index = random(currentPot.length - 1);
      handleTeamBallPick(index);
    }
  }, [isFastDraw, isGeneratingPairings, displayedPots]);

  return (
    <div className={styles.root}>
      <Portal
        tagName="div"
        modalRoot={document.getElementById('navbar-left-container')!}
      >
        <Button
          type="button"
          isDisabled={!isScheduleDone}
          onClick={() => {
            setIsMatchdayMode(prev => !prev);
          }}
        >
          {isMatchdayMode ? 'Back to draw' : 'Display schedule'}
        </Button>
      </Portal>

      {isMatchdayMode ? (
        <Schedule
          tournament={tournament}
          schedule={schedule}
        />
      ) : (
        <>
          <header className={styles['draw-header']}>
            <div>
              <span className={styles['competition-kicker']}>UEFA</span>

              <h1>
                {tournament === 'cl'
                  ? 'Champions League'
                  : tournament === 'el'
                    ? 'Europa League'
                    : 'Conference League'}
              </h1>

              <p>League Phase Draw</p>
            </div>

            <div className={styles['season-badge']}>
              {season}/{String(season + 1).slice(-2)}
            </div>
          </header>

          <main className={styles['draw-stage']}>
            <section className={styles['draw-main']}>
              <div className={styles['progress-row']}>
                <div>
                  <span>DRAW PROGRESS</span>
                  <strong>
                    {pairings.length} / {numMatches}
                  </strong>
                </div>

                <div className={styles['progress-track']}>
                  <div
                    className={styles['progress-value']}
                    style={{
                      width: `${Math.min(
                        100,
                        (pairings.length / numMatches) * 100,
                      )}%`,
                    }}
                  />
                </div>
              </div>

              <div className={styles['team-stage']}>
                <span className={styles['team-stage-label']}>
                  {isFixturesDone
                    ? 'DRAW COMPLETE'
                    : isGeneratingPairings
                      ? 'DRAWING OPPONENTS'
                      : selectedTeam
                        ? 'CURRENT TEAM'
                        : 'SELECT A BALL'}
                </span>

                {selectedTeam ? (
                  <>
                    <ContentWithFlag
                      country={selectedTeam.country}
                      className={styles['hero-team']}
                    >
                      {selectedTeam.name}
                    </ContentWithFlag>

                    <div className={styles['team-meta']}>
                      POT {currentPotIndex + 1}
                    </div>

                    {isGeneratingPairings && (
                      <div className={styles['drawing-status']}>
                        Finding opponents
                        <Dots
                          initialNum={0}
                          maxNum={3}
                          interval={1000}
                        />
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div className={styles['empty-emblem']}>★</div>

                    <h2>Choose the next team</h2>

                    <p>Pick one of the balls below to begin the draw.</p>
                  </>
                )}
              </div>

              {!isFastDraw && !isScheduleGenerating && !isScheduleDone && (
                <div className={styles['bowl-section']}>
                  <div className={styles['bowl-heading']}>
                    <span>
                      POT {Math.min(currentPotIndex + 1, pots.length)}
                    </span>

                    {!isFixturesDone && (
                      <span>
                        {displayedPots[currentPotIndex]?.length ?? 0} teams
                        remaining
                      </span>
                    )}
                  </div>

                  <TeamBowl
                    responsiveNumItems={pots[0].length}
                    forceNoSelect={isGeneratingPairings}
                    display
                    displayTeams={isXRay}
                    selectedTeam={
                      isFixturesDone || isGeneratingPairings
                        ? selectedTeam
                        : null
                    }
                    pot={
                      isFixturesDone
                        ? [selectedTeam!]
                        : displayedPots[currentPotIndex]
                    }
                    onPick={handleTeamBallPick}
                  />
                </div>
              )}
            </section>

            <aside className={styles['opponents-panel']}>
              <div className={styles['opponents-heading']}>
                <div>
                  <span>OPPONENTS</span>

                  <h2>
                    {selectedTeam ? selectedTeam.name : 'Waiting for draw'}
                  </h2>
                </div>

                {selectedTeam && (
                  <span className={styles['opponent-counter']}>
                    {
                      pairings.filter(
                        m => m[0] === selectedTeam || m[1] === selectedTeam,
                      ).length
                    }
                    /{numMatchdays}
                  </span>
                )}
              </div>

              {selectedTeam ? (
                <div className={styles['home-away-grid']}>
                  <section className={styles['opponent-column']}>
                    <div className={styles['location-heading']}>
                      <span className={styles['home-dot']} />
                      HOME
                    </div>

                    <OpponentList
                      key={`${selectedTeam.id}-home`}
                      className={styles['opponent-list']}
                      animationDurationMs={Math.min(
                        animationDurationMsRef.current,
                        500,
                      )}
                      data={orderBy(
                        pairings.filter(m => m[0] === selectedTeam),
                        [
                          m =>
                            Math.floor(indexByTeam.get(m[1])! / pots[0].length),
                        ],
                      ).map(m => ({
                        team: m[1],
                        location: 'h' as const,
                      }))}
                    />
                  </section>

                  <section className={styles['opponent-column']}>
                    <div className={styles['location-heading']}>
                      <span className={styles['away-dot']} />
                      AWAY
                    </div>

                    <OpponentList
                      key={`${selectedTeam.id}-away`}
                      className={styles['opponent-list']}
                      animationDurationMs={Math.min(
                        animationDurationMsRef.current,
                        500,
                      )}
                      data={orderBy(
                        pairings.filter(m => m[1] === selectedTeam),
                        [
                          m =>
                            Math.floor(indexByTeam.get(m[0])! / pots[0].length),
                        ],
                      ).map(m => ({
                        team: m[0],
                        location: 'a' as const,
                      }))}
                    />
                  </section>
                </div>
              ) : (
                <div className={styles['opponents-empty']}>
                  Opponents will appear here after a team is drawn.
                </div>
              )}

              {isFixturesDone && !isScheduleGenerating && !isScheduleDone && (
                <div className={styles['schedule-ready']}>
                  <span>DRAW COMPLETE</span>

                  <h3>All {numMatches} matches are ready.</h3>

                  <p>You can now generate the full matchday schedule.</p>

                  <Button
                    className={styles['generate-schedule-button']}
                    onClick={startGeneratingSchedule}
                  >
                    Generate schedule
                  </Button>
                </div>
              )}

              {isScheduleGenerating && !isScheduleDone && (
                <div className={styles['schedule-ready']}>
                  <span>GENERATING SCHEDULE</span>

                  <h3>Please wait</h3>

                  <p>This may take between a few seconds and an hour.</p>

                  <ScheduleCreationDescription
                    season={season}
                    teams={allTeams}
                  />

                  {elapsedTimeFormatted !== undefined && (
                    <p>Elapsed time: {elapsedTimeFormatted}</p>
                  )}
                </div>
              )}

              {isScheduleDone && (
                <div className={styles['schedule-ready']}>
                  <span>SCHEDULE READY</span>

                  <h3>Matchdays generated</h3>

                  <p>Generation took {elapsedTimeFormatted}.</p>
                </div>
              )}
            </aside>
          </main>

          <section className={styles['matrix-section']}>
            <button
              type="button"
              className={styles['matrix-toggle']}
              onClick={() => {
                setIsMatrixVisible(prev => !prev);
              }}
            >
              {isMatrixVisible
                ? 'Hide full draw matrix'
                : 'View full draw matrix'}
            </button>

            {isMatrixVisible && (
              <div className={styles['matrix-container']}>
                <Matrix
                  allTeams={allTeams}
                  numMatchdays={numMatchdays}
                  pairings={pairings}
                  schedule={schedule}
                  potSize={pots[0].length}
                  noCellAnimation={isScheduleDone}
                />
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export default memo(LeagueStage);
