# Pour-over

A clean, bright cup for one person. Takes about **three minutes** once the water is hot.

## You need

- 18 g of coffee, ground *medium-fine*
- 300 g of water at `94 °C`
- A cone, a paper filter and a scale

## Steps

1. Rinse the filter with hot water and throw the water away.
2. Add the coffee and level the bed.
3. Pour 45 g of water and wait 40 seconds. This is the **bloom**.
4. Pour up to 180 g in slow circles.
5. Pour up to 300 g and let it drain.

> If it tastes sour, grind finer. If it tastes bitter, grind coarser.

## Pour schedule

| Time | Scale reads | What to do     |
| ---- | ----------- | -------------- |
| 0:00 | 45 g        | Bloom          |
| 0:40 | 180 g       | First pour     |
| 1:20 | 300 g       | Second pour    |
| 3:00 | 300 g       | Lift the cone  |

## Fix the taste

- **Sour or thin**: grind finer, or use hotter water
- **Bitter or dry**: grind coarser, or pour faster
- **Weak**: use 1 g more coffee
- **Muddy**: swirl less at the end

## Pick a filter

1. *Paper* gives the cleanest cup.
2. *Metal* lets more oil through.
3. *Cloth* sits in between, but needs care.

## Scale it up

The ratio stays the same for any size:

```ts
const RATIO = 300 / 18

export const waterFor = (coffee: number): number => {
	// Round to whole grams: kitchen scales rarely do better.
	return Math.round(coffee * RATIO)
}

console.log(waterFor(30)) // 500
```

## Next

- Try the same coffee as an [AeroPress](aeropress.md)
- Read about [grind size](../reference/grind-size.md)
- Write the result in the journal
