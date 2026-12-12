"""ParcelKit 1.4 release candidate from the Oria README demo. Prices are in USD."""


def shipping(subtotal, destination="domestic", speed="standard"):
    if subtotal < 0:
        raise ValueError("subtotal must be non-negative")
    if speed == "express":
        return 12 if destination == "domestic" else 24
    if destination == "international":
        return 15
    return 0 if subtotal > 50 else 5
