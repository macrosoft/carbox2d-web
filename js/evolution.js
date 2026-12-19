// Selection & breeding — используется только внутри physics worker'а
// (подключается через importScripts в physics_worker.js).
const Evolution = (function () {
    'use strict';

    function shuffle(arr) {
        for (let q = arr.length - 1; q > 0; q--) {
            const swapIdx = Math.floor(Math.random() * (q + 1));
            const tmp = arr[q];
            arr[q] = arr[swapIdx];
            arr[swapIdx] = tmp;
        }
        return arr;
    }

    function calcStats(results) {
        let totalScore = 0;
        let maxScore = 0;
        for (let r = 0; r < results.length; r++) {
            totalScore += results[r].score;
            if (results[r].score > maxScore) maxScore = results[r].score;
        }
        return { avg: totalScore / results.length, max: maxScore };
    }

    function computeUniquenessIndex(eliteGenes, otherGenes) {
        let diff = 0;
        for (let i = 0; i < Config.NUM_SEGMENTS; i++) {
            diff += Math.abs(eliteGenes[i * 2] - otherGenes[i * 2]);
            diff += Math.abs(eliteGenes[i * 2 + 1] - otherGenes[i * 2 + 1]);
            const eliteBin = eliteGenes[16 + i * 3] > Config.WHEEL_PROB0 ? 0 : 1;
            const otherBin = otherGenes[16 + i * 3] > Config.WHEEL_PROB0 ? 0 : 1;
            diff += Math.abs(eliteBin - otherBin);
        }
        return diff;
    }

    function generateInitialPopulation() {
        const population = [];
        for (let i = 0; i < Config.POPULATION_SIZE; i++) {
            const chromo = Chromosome.generate();
            chromo.parents = null;
            population.push(chromo);
        }
        return population;
    }

    // 4-tier selection (см. AGENTS.md → Population):
    // [0] elitism, [1..3] random, [4..11] top × unique, [12..19] top × random mass,
    // [20..31] remaining mass pairs.
    function nextGeneration(prevPopulation, prevResults) {
        const population = [];
        const indexed = [];

        for (let k = 0; k < Config.POPULATION_SIZE; k++) {
            indexed.push({ chromo: prevPopulation[k], score: prevResults[k].score, time: prevResults[k].time, origIndex: k });
        }
        indexed.sort(function (a, b) {
            if (b.score !== a.score) return b.score - a.score;
            return a.time - b.time;
        });

        const parentSet = new Set();
        for (let i = 0; i < Config.TOP_CROSS_COUNT; i++) parentSet.add(i);

        // top-N of mass (indexed[TOP_CROSS_COUNT..POPULATION_SIZE-2*TOP_CROSS_COUNT),
        // всего 20 кандидатов при дефолтных настройках) — найти TOP_CROSS_COUNT
        // самых уникальных относительно элиты. Выведено из Config, а не хардкод 24
        const MASS_POOL_END = Config.POPULATION_SIZE - Config.TOP_CROSS_COUNT * 2;
        const uniquenessValues = [];
        for (let i = Config.TOP_CROSS_COUNT; i < MASS_POOL_END; i++) {
            const u = computeUniquenessIndex(indexed[0].chromo.genes, indexed[i].chromo.genes);
            uniquenessValues.push({ index: i, value: u });
        }
        uniquenessValues.sort(function (a, b) { return b.value - a.value; });

        const uniqueIndices = new Set();
        for (let i = 0; i < Config.TOP_CROSS_COUNT; i++) {
            const idx = uniquenessValues[i].index;
            uniqueIndices.add(idx);
            parentSet.add(idx);
            indexed[idx].isUnique = true;
        }

        // remaining mass (4..31) excluding uniques, shuffled
        const remainingIndices = [];
        for (let i = 4; i < Config.POPULATION_SIZE; i++) {
            if (!uniqueIndices.has(i)) remainingIndices.push(i);
        }
        shuffle(remainingIndices);

        const randomIndices = remainingIndices.slice(0, Config.TOP_CROSS_COUNT);
        for (let i = 0; i < remainingIndices.length; i++) parentSet.add(remainingIndices[i]);

        for (let m = 0; m < indexed.length; m++) {
            indexed[m].hasOffspring = parentSet.has(m);
            indexed[m].isElite = m < Config.TOP_CROSS_COUNT;
        }

        const prevIndexed = indexed.slice().sort(function (a, b) { return a.origIndex - b.origIndex; });

        for (let e = 0; e < Config.ELITE_COUNT; e++) {
            population.push(Chromosome.clone(indexed[e].chromo));
            population[population.length - 1].parents = [indexed[e].chromo];
        }

        for (let n = 0; n < Config.RANDOM_COUNT; n++) {
            const chromo = Chromosome.generate();
            chromo.parents = null;
            population.push(chromo);
        }

        const sortedUnique = [...uniqueIndices].sort(function (a, b) { return a - b; });
        for (let i = 0; i < Config.TOP_CROSS_COUNT; i++) {
            const pa = indexed[i].chromo;
            const pb = indexed[sortedUnique[i]].chromo;
            const result = Chromosome.crossover(pa, pb);
            result.offspringA.parents = [pa, pb];
            result.offspringB.parents = [pa, pb];
            population.push(result.offspringA);
            population.push(result.offspringB);
        }

        for (let i = 0; i < Config.TOP_CROSS_COUNT; i++) {
            const pa = indexed[i].chromo;
            const pb = indexed[randomIndices[i]].chromo;
            const result = Chromosome.crossover(pa, pb);
            result.offspringA.parents = [pa, pb];
            result.offspringB.parents = [pa, pb];
            population.push(result.offspringA);
            population.push(result.offspringB);
        }

        for (let i = 0; i < remainingIndices.length; i += 2) {
            const pa = indexed[remainingIndices[i]].chromo;
            const pb = indexed[remainingIndices[i + 1]].chromo;
            const result = Chromosome.crossover(pa, pb);
            result.offspringA.parents = [pa, pb];
            population.push(result.offspringA);
        }

        return { population: population, prevIndexed: prevIndexed };
    }

    return {
        generateInitialPopulation: generateInitialPopulation,
        nextGeneration: nextGeneration,
        calcStats: calcStats
    };
})();