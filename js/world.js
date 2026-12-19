const World = (function () {
    'use strict';

    const DEBRIS_FILTER = { filterCategoryBits: Config.CAT_DEBRIS, filterMaskBits: Config.CAT_CAR | Config.CAT_TRACK | Config.CAT_DEBRIS };
    const DEBRIS_PENDING_FILTER = { filterCategoryBits: Config.CAT_DEBRIS, filterMaskBits: Config.CAT_TRACK | Config.CAT_DEBRIS };
    const TRACK_FILTER = { filterCategoryBits: Config.CAT_TRACK, filterMaskBits: Config.CAT_CAR | Config.CAT_DEBRIS | Config.CAT_SPARK };

    let _trackCount = 0;
    let _trackData = null;

    function loadTrack(track) {
        _trackCount = track.count;
        _trackData = track.data;
    }

    function calcTorque(chassis) {
        const wheelCount = chassis.wheels.filter(w => w !== null).length;
        return chassis.getMass() * Config.MASS_MULT / Math.pow(2, Math.max(wheelCount - 1, 0));
    }

    function buildTrack(worldInstance) {
        const trackBody = worldInstance.createBody({ type: 'static', position: planck.Vec2(0, 0) });

        trackBody.createFixture(
            new planck.BoxShape(10, Config.TRACK_THICK, planck.Vec2(-513, 0), 0),
            { density: 0, friction: Config.TRACK_FRICTION, restitution: 0, ...TRACK_FILTER }
        );

        for (let i = 0; i < _trackCount; i++) {
            const base = i * 3;
            trackBody.createFixture(
                new planck.BoxShape(Config.TRACK_HALF_W, Config.TRACK_THICK, planck.Vec2(_trackData[base], _trackData[base + 1]), _trackData[base + 2]),
                { density: 0, friction: Config.TRACK_FRICTION, restitution: 0, ...TRACK_FILTER }
            );
        }

        return trackBody;
    }

    function cloneShape(fixture) {
        const shape = fixture.getShape();
        if (shape.m_vertices) {
            const verts = shape.m_vertices;
            const cloned = [];
            for (let i = 0; i < verts.length; i++) {
                cloned.push(planck.Vec2(verts[i].x, verts[i].y));
            }
            return new planck.PolygonShape(cloned);
        } else if (shape.m_radius !== undefined) {
            return new planck.CircleShape(shape.m_radius);
        }
        return null;
    }

    function initPhysics(worldInstance) {
        worldInstance.world = new planck.World({
            gravity: planck.Vec2(0, Config.GRAVITY),
            continuousPhysics: true,
            autoClearForces: true
        });
        worldInstance.trackBody = buildTrack(worldInstance.world);
        worldInstance.world.on('post-solve', (contact, impulse) => worldInstance.onPostSolve(contact, impulse));
    }

    World.prototype._initState = function (chromo) {
        this.chromo = chromo;
        initPhysics(this);
        const carData = CarBuilder.computeCarData(chromo);
        this.chassis = CarFactory.createCar(this.world, chromo, carData);
        // Фактическая позиция тела, куда CarFactory поставил машину, —
        // а не пересчёт computeDropY вторым разом. ВАЖНО: getPosition()
        // возвращает живую ссылку на внутренний m_xf.p, поэтому клонируем,
        // иначе startPos будет дрейфовать вместе с машиной
        const p = this.chassis.getPosition();
        this.startPos = planck.Vec2(p.x, p.y);
        this.iteration = 0;
        this.maxPosition = 0;
        this.furthestPos = null;
        this.slow = 0;
        this.prevDist = 0;
        this.stopped = false;
        this.torque = calcTorque(this.chassis);
        this.sparks = [];
        this.sparkList = [];
        this.debrisPending = [];
        this.prng = PRNG.create(PRNG.hashChromosome(chromo.genes));
    };

    function World(chromo) {
        this._initState(chromo);
        this.TRACK_LENGTH = Config.TRACK_LENGTH;
        this.MAX_ITERATION = Math.round(Config.TIME_LIMIT / Config.TIME_STEP);
    }

    World.prototype.reset = function (newChromo) {
        this._initState(newChromo || this.chromo);
    };

    World.prototype.onPostSolve = function(contact, impulse) {
        for (let fb = 0; fb < 2; fb++) {
            const impulses = impulse.normalImpulses;
            if (!impulses || impulses.length === 0) continue;
            const fixture = fb === 0 ? contact.getFixtureA() : contact.getFixtureB();
            const maxImpulse = Math.max(...impulses);

            let fixtureColor = null;

            const segIdx = fixture.segmentIndex;
            if (segIdx !== undefined && segIdx !== null) {
                fixtureColor = this.chassis.colors ? this.chassis.colors[segIdx] : null;

                // breakStrength предрассчитан при создании фикстуры (car_factory)
                if (this.chassis.segFixtures[segIdx] && maxImpulse > fixture.breakStrength) {
                    this.chassis.segmentBreakFlags[segIdx] = true;
                }
            }

            const wheelIdx = fixture.axleMount || fixture.axleBodyFixture ? fixture.wheelIndex : -1;
            if (wheelIdx !== -1) {
                fixtureColor = this.chassis.axleColors ? this.chassis.axleColors[wheelIdx] : null;

                if (maxImpulse > fixture.breakStrength) {
                    this.chassis.axleBreakFlags[wheelIdx] = true;
                }
            }

            if (fixtureColor) {
                const wm = contact.getWorldManifold();
                if (wm && wm.points) {
                    for (let i = 0; i < wm.pointCount; i++) {
                        this.addSparksList(
                            impulses[i] || maxImpulse,
                            wm.points[i],
                            fixtureColor
                        );
                    }
                }
            }
        }
    };

    World.prototype.destroyWheel = function (i) {
        const chassis = this.chassis;
        const spring = chassis.springs[i];
        if (spring) {
            this.world.destroyJoint(spring);
            chassis.springs[i] = null;
        }

        const mountFixture = chassis.mountFixtures[i];
        if (mountFixture) {
            chassis.destroyFixture(mountFixture);
            chassis.mountFixtures[i] = null;
        }

        const slot = chassis.axleShapeSlots[i];
        // Только при первом разрушении: обломки оси плодим один раз
        if (slot && slot.fixture) {
            slot.body.destroyFixture(slot.fixture);
            slot.fixture = null;
            const axleDebrisFixt = slot.body.createFixture(
                new planck.BoxShape(Config.AXLE_BOX_HW, Config.AXLE_BOX_HH, planck.Vec2(Config.AXLE_BOX_OFFSET_X, Config.AXLE_BOX_OFFSET_Y), 0),
                { density: 20, friction: Config.TRACK_FRICTION, restitution: 0.05, ...DEBRIS_PENDING_FILTER }
            );
            const mountDebrisFixt = slot.body.createFixture(
                new planck.BoxShape(Config.MOUNT_BOX_HW, Config.MOUNT_BOX_HH, planck.Vec2(0, 0), 0),
                { density: 2, friction: Config.TRACK_FRICTION, restitution: 0.05, ...DEBRIS_PENDING_FILTER }
            );
            this.debrisPending.push({ fixture: axleDebrisFixt, body: slot.body, nextStep: 0 });
            this.debrisPending.push({ fixture: mountDebrisFixt, body: slot.body, nextStep: 0 });
        }

        const wheel = chassis.wheels[i];
        if (wheel) {
            wheel.joint.setMotorSpeed(0);
            wheel.joint.setMaxMotorTorque(0);
        }

        chassis.wheelActive[i] = false;
    };

    World.prototype.recalcTorque = function () {
        const activeWheels = this.chassis.wheelActive.filter(a => a).length;
        this.torque = this.chassis.getMass() * Config.MASS_MULT / Math.pow(2, Math.max(activeWheels - 1, 0));
    };

    World.prototype.addSparksList = function (impulses, pos, color) {
        if (impulses > Config.SPARK_IMPULSE_THRESHOLD) {
            const count = Math.min(Math.floor(impulses / 4), 32);
            this.sparkList.push({ count, pos: planck.Vec2(pos.x, pos.y), color });
        }
    };

    World.prototype.updateSparks = function () {
        const world = this.world;
        const prng = this.prng;

        while (this.sparkList.length > 0) {
            const entry = this.sparkList.shift();
            for (let i = 0; i < entry.count; i++) {
                if (this.sparks.length >= Config.MAX_SPARK_COUNT) continue;

                const hw = prng.next() / 30 + 0.02;
                const hh = prng.next() / 30 + 0.02;

                const body = world.createBody({
                    type: 'dynamic',
                    position: entry.pos,
                    allowSleep: false,
                    bullet: true
                });
                body.createFixture(new planck.BoxShape(hw, hh), {
                    density: 0.5,
                    restitution: 0.7,
                    filterCategoryBits: Config.CAT_SPARK,
                    filterMaskBits: Config.CAT_TRACK
                });

                const speed = Math.max(3.0, this.getSpeed());
                const vx = (prng.next() * 0.75 + 0.25) * speed * 2 - speed;
                const vy = (prng.next() * 0.75 + 0.25) * speed;
                body.setLinearVelocity(planck.Vec2(vx, vy));

                this.sparks.push({ body, color: entry.color });
            }
        }

        let i = 0;
        while (i < this.sparks.length) {
            const vel = this.sparks[i].body.getLinearVelocity();
            if (Math.abs(vel.x) < 0.01 && Math.abs(vel.y) < 0.01) {
                world.destroyBody(this.sparks[i].body);
                this.sparks.splice(i, 1);
                continue;
            }
            i++;
        }
    };

    World.prototype.breakSegment = function (i) {
        const chassis = this.chassis;
        const fixture = chassis.segFixtures[i];
        if (!fixture) return;

        chassis.brokeNum++;

        const shape = cloneShape(fixture);
        const pos = chassis.getPosition();
        const angle = chassis.getAngle();
        const vel = chassis.getLinearVelocity();

        chassis.destroyFixture(fixture);
        chassis.segFixtures[i] = null;

        const debrisBody = this.world.createBody({
            type: 'dynamic',
            position: pos,
            angle: angle,
            allowSleep: false
        });
        const debrisFixt = debrisBody.createFixture(shape, { density: 2, friction: Config.TRACK_FRICTION, restitution: 0.05, ...DEBRIS_PENDING_FILTER });
        this.debrisPending.push({ fixture: debrisFixt, body: debrisBody, nextStep: 0 });
        debrisBody.setLinearVelocity(vel);
        debrisBody.setAngularVelocity(chassis.getAngularVelocity());

        chassis.debris.push({ body: debrisBody, color: chassis.colors[i] });

        for (let w = 0; w < chassis.wheelOnSegment.length; w++) {
            if (chassis.wheelOnSegment[w] === i && chassis.wheelActive[w]) {
                this.destroyWheel(w);
            }
        }

        this.recalcTorque();
    };

    World.prototype.processBreakage = function () {
        const chassis = this.chassis;

        for (let i = 0; i < Config.NUM_SEGMENTS; i++) {
            if (!chassis.segmentBreakFlags[i]) continue;
            chassis.segmentBreakFlags[i] = false;
            if (!chassis.segFixtures[i]) continue;
            if (chassis.brokeNum >= Config.MAX_BROKEN) continue;
            this.breakSegment(i);
        }

        for (let i = 0; i < chassis.axleBreakFlags.length; i++) {
            if (!chassis.axleBreakFlags[i]) continue;
            chassis.axleBreakFlags[i] = false;
            if (!chassis.wheelActive[i]) continue;
            this.destroyWheel(i);
            this.recalcTorque();
        }
    };

    function aabbOverlap(a, b) {
        return a.lowerBound.x < b.upperBound.x
            && a.upperBound.x > b.lowerBound.x
            && a.lowerBound.y < b.upperBound.y
            && a.upperBound.y > b.lowerBound.y;
    }

    World.prototype.processPendingDebris = function () {
        const chassis = this.chassis;
        for (let d = this.debrisPending.length - 1; d >= 0; d--) {
            const entry = this.debrisPending[d];
            if (this.iteration < entry.nextStep) continue;
            entry.nextStep = this.iteration + 15;

            const pendingAABB = entry.fixture.getAABB(0);
            let overlap = false;
            for (let i = 0; i < Config.NUM_SEGMENTS; i++) {
                const sf = chassis.segFixtures[i];
                if (!sf) continue;
                if (aabbOverlap(pendingAABB, sf.getAABB(0))) {
                    overlap = true;
                    break;
                }
            }
            if (!overlap) {
                for (let i = 0; i < chassis.mountFixtures.length; i++) {
                    const mf = chassis.mountFixtures[i];
                    if (!mf) continue;
                    if (aabbOverlap(pendingAABB, mf.getAABB(0))) {
                        overlap = true;
                        break;
                    }
                }
            }
            if (!overlap) {
                entry.fixture.setFilterData({ categoryBits: Config.CAT_DEBRIS, maskBits: Config.CAT_CAR | Config.CAT_TRACK | Config.CAT_DEBRIS, groupIndex: 0 });
                this.debrisPending.splice(d, 1);
            }
        }
    };

    World.prototype._applyMotorTorque = function () {
        for (let i = 0; i < this.chassis.wheels.length; i++) {
            const wheel = this.chassis.wheels[i];
            if (wheel && this.chassis.wheelActive[i]) {
                wheel.joint.setMaxMotorTorque(this.torque);
            }
        }
    };

    World.prototype._applySuspension = function () {
        const baseSpringForce = Config.SPRING_K * this.chassis.getMass();
        for (let i = 0; i < this.chassis.springs.length; i++) {
            const joint = this.chassis.springs[i];
            if (!joint) continue;
            const translation = joint.getJointTranslation();
            joint.setMaxMotorForce(baseSpringForce + Config.SPRING_DAMPING_MULT * baseSpringForce * translation * translation);
            joint.setMotorSpeed(Config.SPRING_SPEED_MULT * translation);
        }
    };

    World.prototype._updateScoring = function () {
        this.iteration++;
        const pos = this.chassis.getPosition();
        const dist = pos.x - this.startPos.x;

        if (dist > this.maxPosition) {
            this.maxPosition = dist;
            this.furthestPos = { x: pos.x, y: pos.y };
        }

        if (dist > this.prevDist + 1) {
            this.slow = 0;
            this.prevDist = dist;
        } else {
            const vel = this.chassis.getLinearVelocity();
            if (vel.x < Config.SLOW_THRESHOLD_X) this.slow++;
        }
    };

    World.prototype._checkStopConditions = function () {
        const dist = this.chassis.getPosition().x - this.startPos.x;
        const maxSlow = dist > Config.DIST_THRESHOLD ? Config.MAX_SLOW_NEAR : Config.MAX_SLOW_FAR;
        return this.slow >= maxSlow
            || dist >= this.TRACK_LENGTH
            || this.iteration > this.MAX_ITERATION
            || dist < Config.BACKWARD_DIST
            || this.chassis.brokeNum >= Config.MAX_BROKEN;
    };

    World.prototype.step = function () {
        this._applyMotorTorque();
        this._applySuspension();

        this.world.step(Config.TIME_STEP, Config.VELOCITY_ITERATIONS, Config.POSITION_ITERATIONS);
        this.processBreakage();
        this.processPendingDebris();
        this.updateSparks();

        this._updateScoring();
        this.stopped = this._checkStopConditions();
    };

    World.prototype.getChassisPos = function () {
        const p = this.chassis.getPosition();
        return { x: p.x, y: p.y };
    };

    World.prototype.getScore = function () {
        return Math.min(this.maxPosition, this.TRACK_LENGTH);
    };

    World.prototype.getSpeed = function () {
        const v = this.chassis.getLinearVelocity();
        return Math.sqrt(v.x * v.x + v.y * v.y);
    };

    World.prototype.getMass = function () {
        let total = this.chassis.getMass();
        for (let i = 0; i < this.chassis.axles.length; i++) {
            if (this.chassis.axles[i] && this.chassis.wheelActive[i]) {
                total += this.chassis.axles[i].getMass();
            }
        }
        for (let i = 0; i < this.chassis.wheels.length; i++) {
            if (this.chassis.wheels[i] && this.chassis.wheelActive[i]) {
                total += this.chassis.wheels[i].body.getMass();
            }
        }
        return total;
    };

    World.prototype.getTorque = function () {
        return this.torque;
    };

    World.prototype.getTime = function () {
        return this.iteration * Config.TIME_STEP;
    };

    World.prototype.getRemainingTime = function () {
        return (this.MAX_ITERATION - this.iteration) * Config.TIME_STEP;
    };

    World.prototype.isStopped = function () {
        return this.stopped;
    };

    function resetWorld(chromo) {
        return new World(chromo);
    }

    return { load: loadTrack, World, reset: resetWorld };
})();
