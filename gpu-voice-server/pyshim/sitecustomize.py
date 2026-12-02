import sys
if not hasattr(sys, "get_int_max_str_digits"):
    _limit = [4300]
    def get_int_max_str_digits():
        return _limit[0]
    def set_int_max_str_digits(maxdigits):
        _limit[0] = maxdigits
    sys.get_int_max_str_digits = get_int_max_str_digits
    sys.set_int_max_str_digits = set_int_max_str_digits
